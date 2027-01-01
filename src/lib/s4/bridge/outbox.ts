import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { audit } from "../../repo/audit";
import { APP_ID, EXPORT_RESOURCES, PROTOCOL_VERSION, eosId, type CounterpartApp, type ExportResource } from "./protocol";
import { decryptSecret, hashToken, outboundConfigured, sign } from "./tokens";
import { noteBridgeChange } from "../../s5/bridge/changes";
import { exportScopeOf, relayAllowed } from "../../s5/bridge/permissions";
import { checkAck, sha256, STATUS_FOR } from "../../s5/bridge/ack";
import { fetchTransport, OutboundRefused, pinnedRequest, resolvePinned, type Lookup, type Transport } from "../../s5/bridge/net";

type Env = Record<string, string | undefined>;
export const MAX_ATTEMPTS = 8;
/** How long a claimed event is reserved for one delivery attempt (a crash mid-send retries after this). */
const LEASE_MS = 60_000;

/**
 * Outbound notifications (optional). Pull is the primary model: connected apps read the feeds.
 * When a connection has an approved address, a token from the other app and BRIDGE_SECRET_KEY is
 * set, change notices can also be pushed as signed webhooks — only when you press "Send pending
 * notices now" (no background job).
 *
 * Sprint 05 (owner audit §1.2/§1.3):
 *  - every event records the scope it needs; permissions are re-checked immediately before each
 *    delivery, in the same transaction that claims the event: a revoked scope → 'cancelled', a
 *    paused connection → 'suspended', a revoked connection → 'cancelled'. Such events are never sent.
 *  - a 2xx or 409 is not delivery: only a matching per-event acknowledgement counts (see ack.ts).
 *    Missing/mismatched acknowledgements are 'failed' and retried with backoff (next_attempt_at).
 *  - no implicit relay: an event may only carry this app's own data (lineage [entertainment_os])
 *    and, at most, data derived from the app it goes to.
 */
export function queueChange(db: DB, resource: ExportResource, resourceId: string, type: "upsert" | "delete", data: Record<string, unknown> | null, opts: { derivedFrom?: string[]; only?: number } = {}) {
  const scope = EXPORT_RESOURCES[resource].scope;
  const conns = (db.prepare(`SELECT c.id, c.app FROM bridge_connection c JOIN bridge_scope s ON s.connection_id = c.id AND s.scope = ? AND s.revoked_at IS NULL WHERE c.status = 'active'`).all(scope) as { id: number; app: CounterpartApp }[])
    .filter((c) => (opts.only == null || c.id === opts.only) && (EXPORT_RESOURCES[resource].apps as readonly string[]).concat("mock").includes(c.app) && relayAllowed(c.app, [APP_ID], opts.derivedFrom ?? []));
  const now = nowIso();
  const ins = db.prepare(`INSERT INTO bridge_event (event_id, connection_id, direction, type, resource, resource_id, origin_app, lineage, payload, payload_hash, status, attempts, created_at, scope) VALUES (?,?, 'out', ?,?,?,?,?,?,?, 'pending', 0, ?, ?)`);
  const payload = data ? JSON.stringify(opts.derivedFrom?.length ? { ...data, derived_from: opts.derivedFrom } : data) : null;
  for (const c of conns) ins.run(`eos-${crypto.randomUUID()}`, c.id, type, resource, resourceId, APP_ID, JSON.stringify([APP_ID]), payload, sha256(payload ?? resourceId), now, scope);
  // A deletion is also a tombstone for feeds, even for apps that only pull.
  if (type === "delete" && !conns.length) ins.run(`eos-${crypto.randomUUID()}`, null, type, resource, resourceId, APP_ID, JSON.stringify([APP_ID]), null, sha256(resourceId), now, scope);
  noteBridgeChange(resource, resourceId, type, db);
  return conns.length;
}

/** Hook for the memory area: call when a memory's "share with Ash HQ" approval changes. */
export function memoryShareChanged(db: DB, memoryUid: string, shared: boolean) {
  return queueChange(db, "memories", eosId("memory", memoryUid), shared ? "upsert" : "delete", shared ? { id: eosId("memory", memoryUid) } : null);
}

export const backoffMs = (attempts: number) => Math.min(6 * 3_600_000, 60_000 * 2 ** Math.max(0, attempts - 1));

/** The exact envelope sent for an event row (deterministic: a retry sends the same bytes). */
export function envelopeFor(r: { event_id: string; type: string; resource: string; resource_id: string; lineage: string; payload: string | null; created_at: string }) {
  return JSON.stringify({ protocol: PROTOCOL_VERSION, event_id: r.event_id, type: r.type, resource: r.resource, resource_id: r.resource_id, origin_app: APP_ID, lineage: JSON.parse(r.lineage), occurred_at: r.created_at, schema_version: "1", version: r.created_at, data: r.payload ? JSON.parse(r.payload) : undefined });
}

type EventRow = { id: number; event_id: string; type: string; resource: string; resource_id: string; lineage: string; payload: string | null; attempts: number; created_at: string; scope: string | null };
export interface DeliveryResult {
  delivered: number; failed: number; skipped: number; cancelled: number; suspended: number; rejected: number; conflicts: number;
  state: "ok" | "inactive" | "paused" | "unconfigured" | "blocked";
  message?: string;
}

/**
 * Deliver due outbound events for one connection. Never throws for delivery failures.
 * `transport`/`fetchImpl` and `lookup` are injectable for contract tests; the default transport
 * pins the validated address and refuses redirects, oversize responses and slow servers.
 */
export async function deliverPending(connectionId: number, opts: { db?: DB; env?: Env; fetchImpl?: typeof fetch; transport?: Transport; now?: number; lookup?: Lookup; limit?: number } = {}): Promise<DeliveryResult> {
  const db = opts.db ?? getDb();
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const nowS = new Date(now).toISOString();
  const res: DeliveryResult = { delivered: 0, failed: 0, skipped: 0, cancelled: 0, suspended: 0, rejected: 0, conflicts: 0, state: "ok" };
  const conn = () => db.prepare(`SELECT id, app, status, base_url, allowed_host, outbound_token_enc FROM bridge_connection WHERE id = ?`).get(connectionId) as { id: number; app: CounterpartApp; status: string; base_url: string | null; allowed_host: string | null; outbound_token_enc: string | null } | undefined;
  const c = conn();
  if (!c || c.status === "revoked") return { ...res, state: "inactive" };
  if (c.status === "paused") {
    res.suspended = db.prepare(`UPDATE bridge_event SET status = 'suspended', error = 'Suspended: the connection is paused.', next_attempt_at = NULL WHERE connection_id = ? AND direction = 'out' AND status IN ('pending','failed')`).run(c.id).changes;
    return { ...res, state: "paused" };
  }
  if (!c.base_url || !c.outbound_token_enc || !outboundConfigured(env)) return { ...res, state: "unconfigured" };
  const setError = (m: string | null) => db.prepare(`UPDATE bridge_connection SET last_error = ? WHERE id = ?`).run(m, c.id);
  let target;
  try {
    target = await resolvePinned(`${c.base_url}/bridge/v1/events`, c.allowed_host, env, opts.lookup);
  } catch (e) {
    const m = (e as Error).message;
    setError(m);
    return { ...res, state: "blocked", message: m };
  }
  const token = decryptSecret(c.outbound_token_enc, env);
  const key = hashToken(token);
  const transport = opts.transport ?? (opts.fetchImpl ? fetchTransport(opts.fetchImpl) : pinnedRequest);
  res.skipped = (db.prepare(`SELECT COUNT(*) n FROM bridge_event WHERE connection_id = ? AND direction = 'out' AND status IN ('pending','failed') AND attempts < ? AND next_attempt_at > ?`).get(c.id, MAX_ATTEMPTS, nowS) as { n: number }).n;

  const claim = db.transaction((after: number): EventRow | "stop" | null => {
    const row = db.prepare(`SELECT id, event_id, type, resource, resource_id, lineage, payload, attempts, created_at, scope FROM bridge_event WHERE connection_id = ? AND direction = 'out' AND status IN ('pending','failed') AND type IN ('upsert','delete') AND attempts < ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?) AND id > ? ORDER BY id LIMIT 1`).get(c.id, MAX_ATTEMPTS, nowS, after) as EventRow | undefined;
    if (!row) return null;
    // Re-check permissions NOW, in the same transaction as the claim.
    const fresh = conn();
    if (!fresh || fresh.status === "revoked") {
      res.cancelled += db.prepare(`UPDATE bridge_event SET status = 'cancelled', error = 'Cancelled: the connection was revoked.', next_attempt_at = NULL, processed_at = ? WHERE connection_id = ? AND direction = 'out' AND status IN ('pending','failed','suspended')`).run(nowS, c.id).changes;
      return "stop";
    }
    if (fresh.status === "paused") {
      res.suspended += db.prepare(`UPDATE bridge_event SET status = 'suspended', error = 'Suspended: the connection is paused.', next_attempt_at = NULL WHERE connection_id = ? AND direction = 'out' AND status IN ('pending','failed')`).run(c.id).changes;
      return "stop";
    }
    const scope = row.scope ?? exportScopeOf(row.resource);
    const granted = scope != null && !!db.prepare(`SELECT 1 FROM bridge_scope WHERE connection_id = ? AND scope = ? AND revoked_at IS NULL`).get(c.id, scope);
    let derived: string[] = [];
    try {
      derived = row.payload ? ((JSON.parse(row.payload) as { derived_from?: string[] }).derived_from ?? []) : [];
    } catch {}
    const lineage = (() => {
      try {
        return JSON.parse(row.lineage) as string[];
      } catch {
        return [];
      }
    })();
    if (!granted || !relayAllowed(fresh.app, lineage, derived)) {
      db.prepare(`UPDATE bridge_event SET status = 'cancelled', error = ?, next_attempt_at = NULL, processed_at = ? WHERE id = ?`).run(!granted ? `Cancelled: permission "${scope ?? row.resource}" is no longer granted.` : "Cancelled: would relay another app's data (not allowed).", nowS, row.id);
      res.cancelled++;
      return { ...row, id: -row.id }; // signal "skip, continue after this id"
    }
    db.prepare(`UPDATE bridge_event SET attempts = attempts + 1, next_attempt_at = ?, processed_at = ? WHERE id = ?`).run(new Date(now + LEASE_MS).toISOString(), nowS, row.id);
    return row;
  });

  let after = 0;
  for (let i = 0; i < (opts.limit ?? 50); i++) {
    const row = claim.immediate(after);
    if (!row || row === "stop") break;
    if (row.id < 0) {
      after = -row.id;
      continue;
    }
    after = row.id;
    const body = envelopeFor(row);
    const hash = sha256(body);
    const ts = String(Math.floor(now / 1000));
    const nonce = crypto.randomBytes(16).toString("base64url");
    let outcome: ReturnType<typeof checkAck>;
    try {
      const r = await transport(target, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-bridge-protocol": PROTOCOL_VERSION, "x-bridge-timestamp": ts, "x-bridge-nonce": nonce, "x-bridge-signature": sign(key, ts, nonce, body), "idempotency-key": row.event_id },
        body,
      });
      outcome = checkAck(r.status, r.body, row.event_id, hash);
    } catch (e) {
      outcome = { ok: false, error: e instanceof OutboundRefused ? e.message : `Network error: ${(e as Error).message.slice(0, 160)}` };
    }
    const attempts = row.attempts + 1;
    if (outcome.ok) {
      const status = STATUS_FOR[outcome.ack.outcome];
      db.prepare(`UPDATE bridge_event SET status = ?, ack = ?, error = ?, next_attempt_at = NULL, processed_at = ? WHERE id = ?`).run(status, JSON.stringify(outcome.ack), outcome.ack.reason ?? null, nowS, row.id);
      if (status === "acknowledged" || status === "already_applied") res.delivered++;
      else if (status === "rejected") res.rejected++;
      else res.conflicts++;
    } else {
      const next = attempts >= MAX_ATTEMPTS ? null : new Date(now + backoffMs(attempts)).toISOString();
      db.prepare(`UPDATE bridge_event SET status = 'failed', error = ?, next_attempt_at = ?, processed_at = ? WHERE id = ?`).run(next ? outcome.error : `${outcome.error} Gave up after ${attempts} attempts.`, next, nowS, row.id);
      res.failed++;
    }
  }
  if (res.delivered || res.rejected || res.conflicts) db.prepare(`UPDATE bridge_connection SET last_sync_at = ? WHERE id = ?`).run(nowS, c.id);
  setError(res.failed ? "Some notices weren't acknowledged; they'll be retried." : null);
  audit(db, "bridge_deliver", "bridge_connection", c.id, { ...res });
  return res;
}
