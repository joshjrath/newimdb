import { getDb, type DB } from "../../db";
import { hasScope } from "./connections";
import { hashToken, sameHash, sign } from "./tokens";
import { isSupportedVersion, SUPPORTED_VERSIONS, type CounterpartApp } from "./protocol";

/** Thrown for every refusal; `status` is the HTTP status the API returns. Messages reveal nothing sensitive. */
export class BridgeError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}

export interface AuthedConnection { id: number; uid: string; app: CounterpartApp; tokenHash: string }

// ---- rate limit: token bucket per connection (in memory; resets on restart) ------------------------
const RATE = { capacity: 120, perMs: 60_000 };
const buckets = new Map<number, { tokens: number; at: number }>();
export function takeToken(connId: number, now = Date.now()): boolean {
  const b = buckets.get(connId) ?? { tokens: RATE.capacity, at: now };
  b.tokens = Math.min(RATE.capacity, b.tokens + ((now - b.at) / RATE.perMs) * RATE.capacity);
  b.at = now;
  if (b.tokens < 1) {
    buckets.set(connId, b);
    return false;
  }
  b.tokens -= 1;
  buckets.set(connId, b);
  return true;
}
export const resetRateLimits = () => buckets.clear();

/**
 * Authenticate a request from a connected app. Reads the database every time, so revocation,
 * pausing and rotation take effect on the very next request.
 */
export function authenticate(headers: Headers, db: DB = getDb(), now = Date.now()): AuthedConnection {
  const m = /^Bearer\s+(\S{20,200})$/.exec(headers.get("authorization") ?? "");
  if (!m) throw new BridgeError(401, "Bearer token required.", "unauthenticated");
  const h = hashToken(m[1]);
  const r = db.prepare(`SELECT id, uid, app, status, inbound_token_hash, token_expires_at FROM bridge_connection WHERE inbound_token_hash = ?`).get(h) as
    | { id: number; uid: string; app: CounterpartApp; status: string; inbound_token_hash: string; token_expires_at: string | null }
    | undefined;
  if (!r || !sameHash(r.inbound_token_hash, h)) throw new BridgeError(401, "Token not recognised.", "unauthenticated");
  if (r.status === "revoked") throw new BridgeError(401, "This connection was revoked.", "revoked");
  if (r.token_expires_at && Date.parse(r.token_expires_at) <= now) throw new BridgeError(401, "Token expired; ask the owner to rotate it.", "expired");
  if (r.status === "paused") throw new BridgeError(403, "This connection is paused by the owner.", "paused");
  const proto = headers.get("x-bridge-protocol");
  if (proto && !isSupportedVersion(proto)) throw new BridgeError(400, `Unsupported protocol version ${proto.slice(0, 10)}; supported: ${SUPPORTED_VERSIONS.join(", ")}.`, "version");
  if (!takeToken(r.id, now)) throw new BridgeError(429, "Rate limit exceeded; retry later.", "rate_limited");
  return { id: r.id, uid: r.uid, app: r.app, tokenHash: h };
}

export function requireScope(db: DB, c: AuthedConnection, scope: string) {
  if (!hasScope(db, c.id, scope)) throw new BridgeError(403, `Scope ${scope} isn't granted to this connection.`, "scope");
}

export const WINDOW_MS = 5 * 60_000;
/** Verify a signed webhook: timestamp within 5 minutes, nonce never seen, HMAC matches. */
export function verifySignature(db: DB, c: AuthedConnection, headers: Headers, body: string, now = Date.now()) {
  const ts = headers.get("x-bridge-timestamp") ?? "";
  const nonce = headers.get("x-bridge-nonce") ?? "";
  const sig = headers.get("x-bridge-signature") ?? "";
  if (!/^\d{10}$/.test(ts) || !/^[A-Za-z0-9_\-]{16,100}$/.test(nonce) || !sig) throw new BridgeError(401, "Signature headers missing.", "signature");
  if (Math.abs(now - Number(ts) * 1000) > WINDOW_MS) throw new BridgeError(401, "Request timestamp outside the 5-minute window.", "stale");
  const expected = sign(c.tokenHash, ts, nonce, body);
  if (!sameHash(expected, sig)) throw new BridgeError(401, "Signature doesn't match.", "signature");
  db.prepare(`DELETE FROM bridge_nonce WHERE seen_at < ?`).run(new Date(now - 2 * WINDOW_MS).toISOString());
  const fresh = db.prepare(`INSERT OR IGNORE INTO bridge_nonce (nonce, seen_at) VALUES (?, ?)`).run(`${c.id}:${nonce}`, new Date(now).toISOString()).changes;
  if (!fresh) throw new BridgeError(409, "Replay detected (nonce already used).", "replay");
}
