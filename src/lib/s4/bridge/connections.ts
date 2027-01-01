import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { allowedScopes, APP_LABEL, PROTOCOL_VERSION, type CounterpartApp } from "./protocol";
import { encryptSecret, hashToken, newToken, outboundConfigured } from "./tokens";
import { validateBaseUrl } from "./urls";

type Env = Record<string, string | undefined>;
export const TOKEN_DAYS = 90;

export interface Connection {
  id: number;
  uid: string;
  app: CounterpartApp;
  label: string;
  baseUrl: string | null;
  status: "pending" | "active" | "paused" | "revoked";
  protocolVersion: string | null;
  tokenExpiresAt: string | null;
  hasOutboundToken: boolean;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  scopes: { scope: string; direction: "export" | "import"; grantedAt: string }[];
}
type Row = { id: number; uid: string; app: CounterpartApp; label: string; base_url: string | null; status: Connection["status"]; protocol_version: string | null; token_expires_at: string | null; outbound_token_enc: string | null; inbound_token_hash: string | null; created_at: string; updated_at: string; revoked_at: string | null };

function view(db: DB, r: Row): Connection {
  return {
    id: r.id, uid: r.uid, app: r.app, label: r.label, baseUrl: r.base_url, status: r.status, protocolVersion: r.protocol_version, tokenExpiresAt: r.token_expires_at,
    hasOutboundToken: !!r.outbound_token_enc, createdAt: r.created_at, updatedAt: r.updated_at, revokedAt: r.revoked_at,
    scopes: (db.prepare(`SELECT scope, direction, granted_at FROM bridge_scope WHERE connection_id = ? AND revoked_at IS NULL ORDER BY direction, scope`).all(r.id) as { scope: string; direction: "export" | "import"; granted_at: string }[]).map((s) => ({ scope: s.scope, direction: s.direction, grantedAt: s.granted_at })),
  };
}
export function rowOf(id: number, db: DB = getDb()): Row {
  const r = db.prepare(`SELECT * FROM bridge_connection WHERE id = ?`).get(id) as Row | undefined;
  if (!r) throw new RepoError("not_found", "That connection doesn't exist.");
  return r;
}
export const getConnection = (id: number, db: DB = getDb()) => view(db, rowOf(id, db));
export function listConnections(db: DB = getDb()): Connection[] {
  return (db.prepare(`SELECT * FROM bridge_connection ORDER BY revoked_at IS NOT NULL, id`).all() as Row[]).map((r) => view(db, r));
}

/**
 * Create a connection. Returns the inbound token ONCE (give it to the other app); only its hash is kept.
 * No scopes are granted: each one is authorised separately. Status starts 'active' only for scopes you grant.
 */
export function createConnection(input: { app: CounterpartApp; label?: string; baseUrl?: string | null }, db: DB = getDb(), env: Env = process.env) {
  const baseUrl = input.baseUrl ? validateBaseUrl(input.baseUrl, env) : null;
  const token = newToken();
  const now = nowIso();
  const exp = new Date(Date.now() + TOKEN_DAYS * 86_400_000).toISOString();
  const { id } = db
    .prepare(`INSERT INTO bridge_connection (uid, app, label, base_url, status, protocol_version, inbound_token_hash, token_expires_at, created_at, updated_at) VALUES (?,?,?,?, 'active', ?, ?, ?, ?, ?) RETURNING id`)
    .get(crypto.randomUUID(), input.app, (input.label?.trim() || APP_LABEL[input.app]).slice(0, 80), baseUrl, PROTOCOL_VERSION, hashToken(token), exp, now, now) as { id: number };
  audit(db, "bridge_connect", "bridge_connection", id, { app: input.app });
  return { connection: getConnection(id, db), token, note: "Copy this token into the other app now. It is shown only once." };
}

export function setScope(id: number, scope: string, granted: boolean, db: DB = getDb()) {
  const c = rowOf(id, db);
  if (c.status === "revoked") throw new RepoError("conflict", "This connection is revoked.");
  const allowed = allowedScopes(c.app).find((s) => s.scope === scope);
  if (!allowed) throw new RepoError("invalid", `${APP_LABEL[c.app]} can't be given "${scope}" (see the permission matrix).`);
  const now = nowIso();
  if (granted) {
    db.prepare(`INSERT INTO bridge_scope (connection_id, scope, direction, granted_at) VALUES (?,?,?,?) ON CONFLICT(connection_id, scope, direction) DO UPDATE SET granted_at = excluded.granted_at, revoked_at = NULL`).run(id, scope, allowed.direction, now);
  } else {
    db.prepare(`UPDATE bridge_scope SET revoked_at = ? WHERE connection_id = ? AND scope = ? AND revoked_at IS NULL`).run(now, id, scope);
  }
  db.prepare(`UPDATE bridge_connection SET updated_at = ? WHERE id = ?`).run(now, id);
  audit(db, granted ? "bridge_scope_grant" : "bridge_scope_revoke", "bridge_connection", id, { scope });
  return getConnection(id, db);
}

export function hasScope(db: DB, connectionId: number, scope: string): boolean {
  return !!db.prepare(`SELECT 1 FROM bridge_scope WHERE connection_id = ? AND scope = ? AND revoked_at IS NULL`).get(connectionId, scope);
}

/** New token; the old one stops working immediately. */
export function rotateToken(id: number, db: DB = getDb()) {
  const c = rowOf(id, db);
  if (c.status === "revoked") throw new RepoError("conflict", "This connection is revoked; create a new one.");
  const token = newToken();
  const now = nowIso();
  db.prepare(`UPDATE bridge_connection SET inbound_token_hash = ?, token_expires_at = ?, updated_at = ? WHERE id = ?`).run(hashToken(token), new Date(Date.now() + TOKEN_DAYS * 86_400_000).toISOString(), now, id);
  audit(db, "bridge_rotate", "bridge_connection", id);
  return { connection: getConnection(id, db), token, note: "The previous token no longer works." };
}

export function setPaused(id: number, paused: boolean, db: DB = getDb()) {
  const c = rowOf(id, db);
  if (c.status === "revoked") throw new RepoError("conflict", "This connection is revoked.");
  db.prepare(`UPDATE bridge_connection SET status = ?, updated_at = ? WHERE id = ?`).run(paused ? "paused" : "active", nowIso(), id);
  audit(db, paused ? "bridge_pause" : "bridge_resume", "bridge_connection", id);
  return getConnection(id, db);
}

export function setBaseUrl(id: number, baseUrl: string | null, db: DB = getDb(), env: Env = process.env) {
  rowOf(id, db);
  db.prepare(`UPDATE bridge_connection SET base_url = ?, updated_at = ? WHERE id = ?`).run(baseUrl ? validateBaseUrl(baseUrl, env) : null, nowIso(), id);
  return getConnection(id, db);
}

/** Store the token the other app issued us (encrypted; needs BRIDGE_SECRET_KEY). */
export function setOutboundToken(id: number, token: string | null, db: DB = getDb(), env: Env = process.env) {
  rowOf(id, db);
  if (token && !outboundConfigured(env)) throw new RepoError("invalid", "BRIDGE_SECRET_KEY isn't configured, so a token from the other app can't be stored securely. Outbound delivery stays off.");
  db.prepare(`UPDATE bridge_connection SET outbound_token_enc = ?, updated_at = ? WHERE id = ?`).run(token ? encryptSecret(token, env) : null, nowIso(), id);
  audit(db, "bridge_outbound_token", "bridge_connection", id, { set: !!token });
  return getConnection(id, db);
}

/**
 * Revoke and disconnect. Access stops immediately (token hash cleared, scopes revoked). You choose
 * whether copies this app received from the other app are kept (clearly marked as from a
 * disconnected app) or removed. Your own records are never touched either way.
 */
export function disconnect(id: number, keepImported: boolean, db: DB = getDb()) {
  return db.transaction(() => {
    const c = rowOf(id, db);
    const now = nowIso();
    db.prepare(`UPDATE bridge_connection SET status = 'revoked', inbound_token_hash = NULL, outbound_token_enc = NULL, revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?`).run(now, now, id);
    db.prepare(`UPDATE bridge_scope SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL`).run(now, id);
    db.prepare(`UPDATE bridge_event SET status = 'skipped', error = 'connection revoked' WHERE connection_id = ? AND direction = 'out' AND status = 'pending'`).run(id);
    const removed = keepImported ? 0 : db.prepare(`DELETE FROM bridge_record WHERE connection_id = ?`).run(id).changes;
    const kept = keepImported ? (db.prepare(`SELECT COUNT(*) n FROM bridge_record WHERE connection_id = ?`).get(id) as { n: number }).n : 0;
    db.prepare(`DELETE FROM bridge_cursor WHERE connection_id = ?`).run(id);
    audit(db, "bridge_disconnect", "bridge_connection", id, { app: c.app, keepImported, removed, kept });
    return { revoked: true, removedCopies: removed, keptCopies: kept };
  })();
}

/** Which watchlists a connection may see (nothing until you choose). */
export interface WatchlistSelection { queue: boolean; lists: number[] }
const selKey = (uid: string) => `bridge:${uid}:watchlists`;
export function getWatchlistSelection(id: number, db: DB = getDb()): WatchlistSelection {
  const v = (db.prepare(`SELECT value FROM app_setting WHERE key = ?`).get(selKey(rowOf(id, db).uid)) as { value: string } | undefined)?.value;
  try {
    const p = v ? (JSON.parse(v) as WatchlistSelection) : null;
    return { queue: !!p?.queue, lists: Array.isArray(p?.lists) ? p!.lists.filter((n) => Number.isInteger(n)) : [] };
  } catch {
    return { queue: false, lists: [] };
  }
}
export function setWatchlistSelection(id: number, sel: WatchlistSelection, db: DB = getDb()) {
  const c = rowOf(id, db);
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(selKey(c.uid), JSON.stringify({ queue: !!sel.queue, lists: [...new Set(sel.lists)] }), nowIso());
  return getWatchlistSelection(id, db);
}
