import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { allowedScopes, APP_LABEL, PROTOCOL_VERSION, type CounterpartApp } from "./protocol";
import { encryptSecret, hashToken, newToken, outboundConfigured } from "./tokens";
import { validateBaseUrl } from "./urls";
import { noteBridgeChange } from "../../s5/bridge/changes";
import { onDisconnect, onPauseChanged, onScopeChanged, retentionOf, type Retention } from "../../s5/bridge/permissions";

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
  /** The one host outbound requests may go to (approved by you when you set the address). */
  allowedHost: string | null;
  retention: Retention;
  lastSyncAt: string | null;
  lastError: string | null;
}
type Row = { id: number; uid: string; app: CounterpartApp; label: string; base_url: string | null; status: Connection["status"]; protocol_version: string | null; token_expires_at: string | null; outbound_token_enc: string | null; inbound_token_hash: string | null; created_at: string; updated_at: string; revoked_at: string | null; allowed_host?: string | null; retention?: Retention; last_sync_at?: string | null; last_error?: string | null };
const hostOf = (url: string | null) => (url ? new URL(url).hostname.replace(/^\[|\]$/g, "") : null);

function view(db: DB, r: Row): Connection {
  return {
    id: r.id, uid: r.uid, app: r.app, label: r.label, baseUrl: r.base_url, status: r.status, protocolVersion: r.protocol_version, tokenExpiresAt: r.token_expires_at,
    hasOutboundToken: !!r.outbound_token_enc, createdAt: r.created_at, updatedAt: r.updated_at, revokedAt: r.revoked_at,
    allowedHost: r.allowed_host ?? null, retention: r.retention ?? "keep", lastSyncAt: r.last_sync_at ?? null, lastError: r.last_error ?? null,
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
    .prepare(`INSERT INTO bridge_connection (uid, app, label, base_url, allowed_host, status, protocol_version, inbound_token_hash, token_expires_at, created_at, updated_at) VALUES (?,?,?,?,?, 'active', ?, ?, ?, ?, ?) RETURNING id`)
    .get(crypto.randomUUID(), input.app, (input.label?.trim() || APP_LABEL[input.app]).slice(0, 80), baseUrl, hostOf(baseUrl), PROTOCOL_VERSION, hashToken(token), exp, now, now) as { id: number };
  audit(db, "bridge_connect", "bridge_connection", id, { app: input.app });
  return { connection: getConnection(id, db), token, note: "Copy this token into the other app now. It is shown only once." };
}

/**
 * Grant or revoke one permission. Revoking is independent of disconnecting and takes effect in the
 * same transaction: queued outgoing events for that scope are cancelled, and copies received under
 * it stop being used (kept, hidden or deleted per your retention choice).
 */
export function setScope(id: number, scope: string, granted: boolean, db: DB = getDb()) {
  const c = rowOf(id, db);
  if (c.status === "revoked") throw new RepoError("conflict", "This connection is revoked.");
  const allowed = allowedScopes(c.app).find((s) => s.scope === scope);
  if (!allowed) throw new RepoError("invalid", `${APP_LABEL[c.app]} can't be given "${scope}" (see the permission matrix).`);
  const now = nowIso();
  const effects = db.transaction(() => {
    if (granted) {
      db.prepare(`INSERT INTO bridge_scope (connection_id, scope, direction, granted_at) VALUES (?,?,?,?) ON CONFLICT(connection_id, scope, direction) DO UPDATE SET granted_at = excluded.granted_at, revoked_at = NULL`).run(id, scope, allowed.direction, now);
    } else {
      db.prepare(`UPDATE bridge_scope SET revoked_at = ? WHERE connection_id = ? AND scope = ? AND revoked_at IS NULL`).run(now, id, scope);
    }
    db.prepare(`UPDATE bridge_connection SET updated_at = ? WHERE id = ?`).run(now, id);
    audit(db, granted ? "bridge_scope_grant" : "bridge_scope_revoke", "bridge_connection", id, { scope });
    return onScopeChanged(db, id, scope, allowed.direction, granted);
  })();
  return { ...getConnection(id, db), effects };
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
  const effects = db.transaction(() => {
    db.prepare(`UPDATE bridge_connection SET status = ?, updated_at = ? WHERE id = ?`).run(paused ? "paused" : "active", nowIso(), id);
    audit(db, paused ? "bridge_pause" : "bridge_resume", "bridge_connection", id);
    return onPauseChanged(db, id, paused);
  })();
  return { ...getConnection(id, db), effects };
}

/** Setting the address is also approving its host: outbound requests may go to that host only. */
export function setBaseUrl(id: number, baseUrl: string | null, db: DB = getDb(), env: Env = process.env) {
  rowOf(id, db);
  const v = baseUrl ? validateBaseUrl(baseUrl, env) : null;
  db.prepare(`UPDATE bridge_connection SET base_url = ?, allowed_host = ?, updated_at = ? WHERE id = ?`).run(v, hostOf(v), nowIso(), id);
  audit(db, "bridge_approve_host", "bridge_connection", id, { host: hostOf(v) });
  return getConnection(id, db);
}

/**
 * Re-authorise: approve the host of the saved address again (connections made before Sprint 05 have
 * no approved host, so outbound stays blocked until you do this), clear the last error and make
 * failed events due now. Revoked connections can't be re-authorised; create a new one.
 */
export function reauthorize(id: number, db: DB = getDb(), env: Env = process.env) {
  const c = rowOf(id, db);
  if (c.status === "revoked") throw new RepoError("conflict", "This connection is revoked; create a new one.");
  const v = c.base_url ? validateBaseUrl(c.base_url, env) : null;
  db.transaction(() => {
    db.prepare(`UPDATE bridge_connection SET allowed_host = ?, last_error = NULL, updated_at = ? WHERE id = ?`).run(hostOf(v), nowIso(), id);
    db.prepare(`UPDATE bridge_event SET next_attempt_at = NULL, attempts = MIN(attempts, 1) WHERE connection_id = ? AND direction = 'out' AND status = 'failed'`).run(id);
    audit(db, "bridge_reauthorize", "bridge_connection", id, { host: hostOf(v) });
  })();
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
 * Revoke and disconnect. Access stops immediately (token hash cleared, scopes revoked, queued
 * events cancelled — never sent). You choose what happens to copies this app received: `true`
 * keeps them (as retained historical copies, or hidden if your retention choice is 'hide'),
 * `false` removes them; or pass a retention value directly. Your own records are never touched.
 */
export function disconnect(id: number, keep: boolean | Retention, db: DB = getDb()) {
  return db.transaction(() => {
    const c = rowOf(id, db);
    const now = nowIso();
    const retention: Retention = keep === false ? "delete" : keep === true ? (retentionOf(db, id) === "hide" ? "hide" : "keep") : keep;
    db.prepare(`UPDATE bridge_connection SET status = 'revoked', inbound_token_hash = NULL, outbound_token_enc = NULL, retention = ?, revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?`).run(retention, now, now, id);
    db.prepare(`UPDATE bridge_scope SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL`).run(now, id);
    const fx = onDisconnect(db, id, retention);
    db.prepare(`DELETE FROM bridge_cursor WHERE connection_id = ?`).run(id);
    audit(db, "bridge_disconnect", "bridge_connection", id, { app: c.app, retention, removed: fx.removed, kept: fx.kept, cancelled: fx.cancelled });
    return { revoked: true, removedCopies: fx.removed, keptCopies: fx.kept, cancelledEvents: fx.cancelled, retention };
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
  const before = getWatchlistSelection(id, db);
  const next = { queue: !!sel.queue, lists: [...new Set(sel.lists)] };
  db.transaction(() => {
    db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(selKey(c.uid), JSON.stringify(next), nowIso());
    // Change feeds: items this connection no longer sees become removals (for this connection only);
    // newly shared lists are sent in full.
    const gone: string[] = [];
    if (before.queue && !next.queue) gone.push(...(db.prepare(`SELECT 'q:' || m.uid AS k FROM queue_item q JOIN media m ON m.id = q.media_id WHERE q.space_id IS NULL`).all() as { k: string }[]).map((r) => r.k));
    for (const l of before.lists.filter((x) => !next.lists.includes(x))) gone.push(...(db.prepare(`SELECT 'l:' || li.list_id || ':' || m.uid AS k FROM list_item li JOIN media m ON m.id = li.media_id WHERE li.list_id = ?`).all(l) as { k: string }[]).map((r) => r.k));
    for (const k of gone) noteBridgeChange("watchlist", `sel:${c.uid}:${k}`, "delete", db);
    if (!before.queue && next.queue) noteBridgeChange("watchlist", "queue", "reorder", db);
    for (const l of next.lists.filter((x) => !before.lists.includes(x))) noteBridgeChange("watchlist", `list:${l}`, "reorder", db);
  })();
  return getWatchlistSelection(id, db);
}
