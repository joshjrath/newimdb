import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { APP_ID, EXPORT_RESOURCES, PROTOCOL_VERSION, eosId, type ExportResource } from "./protocol";
import { decryptSecret, hashToken, outboundConfigured, sign } from "./tokens";
import { assertPublicHost } from "./urls";

type Env = Record<string, string | undefined>;
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const MAX_ATTEMPTS = 8;

/**
 * Outbound notifications (optional). Pull is the primary model: connected apps read the feeds.
 * When a connection has a base URL, a token from the other app and BRIDGE_SECRET_KEY is set, change
 * notices can also be pushed as signed webhooks — only when you press "Sync now" (no background job).
 */
export function queueChange(db: DB, resource: ExportResource, resourceId: string, type: "upsert" | "delete", data: Record<string, unknown> | null) {
  const scope = EXPORT_RESOURCES[resource].scope;
  const conns = db.prepare(`SELECT c.id FROM bridge_connection c JOIN bridge_scope s ON s.connection_id = c.id AND s.scope = ? AND s.revoked_at IS NULL WHERE c.status = 'active'`).all(scope) as { id: number }[];
  const now = nowIso();
  const ins = db.prepare(`INSERT INTO bridge_event (event_id, connection_id, direction, type, resource, resource_id, origin_app, lineage, payload, payload_hash, status, attempts, created_at) VALUES (?,?, 'out', ?,?,?,?,?,?,?, 'pending', 0, ?)`);
  for (const c of conns) {
    const payload = data ? JSON.stringify(data) : null;
    ins.run(`eos-${crypto.randomUUID()}`, c.id, type, resource, resourceId, APP_ID, JSON.stringify([APP_ID]), payload, sha(payload ?? resourceId), now);
  }
  // A deletion is also a tombstone for feeds, even for apps that only pull.
  if (type === "delete" && !conns.length) ins.run(`eos-${crypto.randomUUID()}`, null, type, resource, resourceId, APP_ID, JSON.stringify([APP_ID]), null, sha(resourceId), now);
  return conns.length;
}

/** Hook for the memory area: call when a memory's "share with Ash HQ" approval changes. */
export function memoryShareChanged(db: DB, memoryUid: string, shared: boolean) {
  return queueChange(db, "memories", eosId("memory", memoryUid), shared ? "upsert" : "delete", shared ? { id: eosId("memory", memoryUid) } : null);
}

const backoffMs = (attempts: number) => Math.min(6 * 3_600_000, 60_000 * 2 ** attempts);

/** Deliver pending outbound events for one connection. Returns what happened; never throws for delivery failures. */
export async function deliverPending(connectionId: number, opts: { db?: DB; env?: Env; fetchImpl?: typeof fetch; now?: number; lookup?: Parameters<typeof assertPublicHost>[2] } = {}) {
  const db = opts.db ?? getDb();
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const c = db.prepare(`SELECT id, status, base_url, outbound_token_enc FROM bridge_connection WHERE id = ?`).get(connectionId) as { id: number; status: string; base_url: string | null; outbound_token_enc: string | null } | undefined;
  if (!c || c.status !== "active") return { delivered: 0, failed: 0, skipped: 0, state: "inactive" as const };
  if (!c.base_url || !c.outbound_token_enc || !outboundConfigured(env)) return { delivered: 0, failed: 0, skipped: 0, state: "unconfigured" as const };
  try {
    await assertPublicHost(c.base_url, env, opts.lookup);
  } catch (e) {
    return { delivered: 0, failed: 0, skipped: 0, state: "blocked" as const, message: (e as Error).message };
  }
  const token = decryptSecret(c.outbound_token_enc, env);
  const key = hashToken(token);
  const rows = db.prepare(`SELECT id, event_id, type, resource, resource_id, lineage, payload, attempts, created_at, processed_at FROM bridge_event WHERE connection_id = ? AND direction = 'out' AND status IN ('pending','failed') AND type IN ('upsert','delete') AND attempts < ? ORDER BY id LIMIT 50`).all(c.id, MAX_ATTEMPTS) as { id: number; event_id: string; type: string; resource: string; resource_id: string; lineage: string; payload: string | null; attempts: number; created_at: string; processed_at: string | null }[];
  let delivered = 0, failed = 0, skipped = 0;
  const f = opts.fetchImpl ?? fetch;
  for (const r of rows) {
    if (r.attempts > 0 && r.processed_at && Date.parse(r.processed_at) + backoffMs(r.attempts) > now) {
      skipped++;
      continue;
    }
    const body = JSON.stringify({ protocol: PROTOCOL_VERSION, event_id: r.event_id, type: r.type, resource: r.resource, resource_id: r.resource_id, origin_app: APP_ID, lineage: JSON.parse(r.lineage), occurred_at: r.created_at, schema_version: "1", version: r.created_at, data: r.payload ? JSON.parse(r.payload) : undefined });
    const ts = String(Math.floor(now / 1000));
    const nonce = crypto.randomBytes(16).toString("base64url");
    let ok = false, err = "";
    try {
      const res = await f(`${c.base_url}/bridge/v1/events`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-bridge-protocol": PROTOCOL_VERSION, "x-bridge-timestamp": ts, "x-bridge-nonce": nonce, "x-bridge-signature": sign(key, ts, nonce, body), "idempotency-key": r.event_id },
        body,
      });
      ok = res.ok || res.status === 409;
      if (!ok) err = `HTTP ${res.status}`;
    } catch (e) {
      err = (e as Error).message.slice(0, 200);
    }
    db.prepare(`UPDATE bridge_event SET status = ?, attempts = attempts + 1, error = ?, processed_at = ? WHERE id = ?`).run(ok ? "delivered" : "failed", ok ? null : err, new Date(now).toISOString(), r.id);
    if (ok) delivered++;
    else failed++;
  }
  return { delivered, failed, skipped, state: "ok" as const };
}
