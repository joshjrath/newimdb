import crypto from "node:crypto";
import { z } from "zod";
import { getDb, nowIso, type DB } from "../../db";
import { OFFLINE_ACTIONS, type SyncOp, type SyncOutcome } from "../contracts";

/**
 * Offline replay (Quick Capture made on a device while offline, sent when it's back).
 *
 * - Server authoritative. Each op carries a device-generated opId; a receipt per opId makes replay
 *   idempotent: sending the same op twice returns the first outcome and changes nothing.
 * - Only OFFLINE_ACTIONS are accepted (nothing destructive can be queued).
 * - Conflicts are explicit: ops that change an existing value carry the version of the record the
 *   device last saw; if the server's record has changed since, the op is NOT applied and the
 *   server's current state is returned. The device then asks you: keep the server's value, or
 *   apply yours as a new, deliberate change. There is no silent last-write-wins.
 */

export const syncOpSchema = z
  .object({
    opId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/),
    deviceId: z.string().regex(/^[A-Za-z0-9_-]{4,80}$/),
    action: z.string().max(40),
    args: z.record(z.string(), z.unknown()),
    baseVersion: z.string().max(200).nullable().optional(),
    createdAt: z.string().max(40),
  })
  .strict();
export const syncBatchSchema = z.object({ ops: z.array(syncOpSchema).min(1).max(50) }).strict();

/** Actions that only add something new (a log entry, a note): a changed record is not a conflict. */
const APPEND_ONLY = new Set(["capture.logMovie", "capture.session", "capture.moment", "capture.note", "capture.watchlist"]);

export type Runner = (action: string, args: unknown) => unknown;

const hashArgs = (action: string, args: unknown) => crypto.createHash("sha256").update(action + "\u0000" + stableJson(args)).digest("hex");
function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

/**
 * The version token of the record an op targets: changes whenever anything personal about the
 * title changes (its metadata version, your review/rating, episode or chapter marks, logs).
 * Devices read it from /api/sync/library and send it back as baseVersion.
 */
export function recordVersion(mediaId: number, db: DB = getDb()): string | null {
  const m = db.prepare(`SELECT version FROM media WHERE id = ?`).get(mediaId) as { version: number } | undefined;
  if (!m) return null;
  const r = db.prepare(`SELECT updated_at, rating FROM review WHERE media_id = ?`).get(mediaId) as { updated_at: string; rating: number | null } | undefined;
  const ep = db
    .prepare(`SELECT MAX(a.updated_at) t, SUM(a.state = 'watched') n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ?`)
    .get(mediaId) as { t: string | null; n: number | null };
  const rd = db.prepare(`SELECT MAX(k.updated_at) t, SUM(k.state = 'read') n FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id WHERE u.media_id = ?`).get(mediaId) as { t: string | null; n: number | null };
  const wl = db.prepare(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`).get(mediaId) as { n: number };
  const raw = [m.version, r?.updated_at ?? "", r?.rating ?? "", ep.t ?? "", ep.n ?? 0, rd.t ?? "", rd.n ?? 0, wl.n].join("|");
  return "v1:" + crypto.createHash("sha256").update(raw).digest("base64url").slice(0, 22);
}

function serverState(mediaId: number, db: DB) {
  const m = db.prepare(`SELECT id, title, type FROM media WHERE id = ?`).get(mediaId) as { id: number; title: string; type: string } | undefined;
  if (!m) return null;
  const r = db.prepare(`SELECT rating, status, updated_at FROM review WHERE media_id = ?`).get(mediaId) as { rating: number | null; status: string | null; updated_at: string } | undefined;
  return { mediaId: m.id, title: m.title, type: m.type, rating: r?.rating ?? null, status: r?.status ?? null, updatedAt: r?.updated_at ?? null, version: recordVersion(mediaId, db) };
}

const targetMedia = (args: Record<string, unknown>) => (Number.isInteger(args.mediaId) && (args.mediaId as number) > 0 ? (args.mediaId as number) : null);

/**
 * Why an op must not be applied, or null.
 *  - next episode / next chapter: the op names the exact episode/unit; if it's already marked on
 *    the server (another device got there first), applying could overwrite its date or rating.
 *  - other changes to an existing value (a rating): the record must still be at the version the
 *    device saw, following this device's own already-applied ops (so several captures on one
 *    title, queued offline in a row, don't conflict with each other).
 *  - append-only captures (a log entry, a note, a session): never a conflict.
 */
function detectConflict(op: SyncOp, mediaId: number | null, db: DB): { message: string; server: unknown } | null {
  if (APPEND_ONLY.has(op.action) || mediaId == null) return null;
  const server = () => serverState(mediaId, db);
  if (!db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(mediaId)) return { message: "That title no longer exists. Nothing was changed.", server: null };
  if (op.action === "capture.nextEpisode" && Number.isInteger(op.args.episodeId)) {
    const e = db.prepare(`SELECT COALESCE(a.state, 'unwatched') state, e.number FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE e.id = ? AND s.media_id = ?`).get(op.args.episodeId, mediaId) as { state: string; number: number } | undefined;
    if (!e) return { message: "That episode isn't part of this title any more. Nothing was changed.", server: server() };
    if (e.state !== "unwatched") return { message: `Episode ${e.number} was already marked ${e.state} (on another device or here). Nothing was overwritten.`, server: server() };
    return null;
  }
  if (op.action === "capture.nextUnit" && Number.isInteger(op.args.unitId)) {
    const u = db.prepare(`SELECT COALESCE(k.state, 'unread') state, u.number FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.id = ? AND u.media_id = ?`).get(op.args.unitId, mediaId) as { state: string; number: string } | undefined;
    if (!u) return { message: "That chapter isn't part of this title any more. Nothing was changed.", server: server() };
    if (u.state !== "unread") return { message: `${u.number} was already marked ${u.state}. Nothing was overwritten.`, server: server() };
    return null;
  }
  if (!op.baseVersion) return null;
  const now = recordVersion(mediaId, db);
  let seen = op.baseVersion;
  const chain = ownTransitions(op.deviceId, db);
  for (let i = 0; i < 100 && seen !== now && chain.has(seen); i++) seen = chain.get(seen)!;
  if (seen === now) return null;
  const st = server();
  return { message: `“${st?.title ?? "This title"}” changed on another device or here since you went offline. Nothing was overwritten.`, server: st };
}

/** Version transitions produced by this device's own applied ops (last 7 days). */
function ownTransitions(deviceId: string, db: DB): Map<string, string> {
  const rows = db.prepare(`SELECT result FROM sync_receipt WHERE device_id = ? AND status = 'applied' AND received_at > ? ORDER BY received_at`).all(deviceId, new Date(Date.now() - 7 * 86400_000).toISOString()) as { result: string | null }[];
  const m = new Map<string, string>();
  for (const r of rows) {
    try {
      const v = JSON.parse(r.result ?? "{}") as { vb?: string | null; va?: string | null };
      if (v.vb && v.va && v.vb !== v.va) m.set(v.vb, v.va);
    } catch {}
  }
  return m;
}

function receiptOutcome(r: { op_id: string; status: string; result: string | null }): SyncOutcome {
  const saved = r.result ? (JSON.parse(r.result) as { message?: string; result?: unknown; server?: unknown }) : {};
  return { opId: r.op_id, status: "duplicate", message: `Already processed (${r.status}).`, result: saved.result, server: saved.server };
}

/** Apply one op. Never throws for a bad op; transient server faults do throw (so the device retries). */
export function applyOp(op: SyncOp, run: Runner, db: DB = getDb()): SyncOutcome {
  const argsHash = hashArgs(op.action, op.args);
  const prior = db.prepare(`SELECT op_id, status, result, args_hash FROM sync_receipt WHERE op_id = ?`).get(op.opId) as { op_id: string; status: string; result: string | null; args_hash: string } | undefined;
  if (prior) {
    if (prior.args_hash === argsHash) return receiptOutcome(prior);
    // A receipt written by the capture action itself (Quick Capture's online attempt carried this op
    // id) uses that action's own hash. Let the action compare: it answers "duplicate" for the same
    // change and "rejected" for different details, and never applies twice.
    const bySync = (() => { try { return (JSON.parse(prior.result ?? "{}") as { src?: string }).src === "sync"; } catch { return true; } })();
    if (!bySync && (OFFLINE_ACTIONS as readonly string[]).includes(op.action)) {
      const out = run(op.action, { ...op.args, opId: op.opId, deviceId: op.deviceId }) as { status?: string; message?: string } | null;
      if (out?.status === "duplicate") return { opId: op.opId, status: "duplicate", message: "Already saved.", result: out };
    }
    return { opId: op.opId, status: "rejected", message: "This operation id was already used for a different change." };
  }
  const record = (status: "applied" | "conflict" | "rejected", payload: { message?: string; result?: unknown; server?: unknown }) =>
    db.prepare(`INSERT INTO sync_receipt (op_id, device_id, action, args_hash, status, result, received_at) VALUES (?,?,?,?,?,?,?)`).run(op.opId, op.deviceId, op.action, argsHash, status, JSON.stringify({ ...payload, src: "sync" }).slice(0, 20_000), nowIso());

  if (!(OFFLINE_ACTIONS as readonly string[]).includes(op.action)) {
    const message = `This action can't be queued offline (${op.action}).`;
    record("rejected", { message });
    return { opId: op.opId, status: "rejected", message };
  }
  const mediaId = targetMedia(op.args);
  const conflict = detectConflict(op, mediaId, db);
  if (conflict) {
    record("conflict", conflict);
    return { opId: op.opId, status: "conflict", ...conflict };
  }
  const versionBefore = mediaId != null ? recordVersion(mediaId, db) : null;
  try {
    const result = db.transaction(() => {
      // Idempotency is handled here (one receipt per op id); the action itself runs without its own.
      const { opId: _o, deviceId: _d, ...args } = op.args as Record<string, unknown>;
      void _o; void _d;
      const out = run(op.action, args);
      // vb/va let later ops from the same device, queued on top of this one, pass the version check.
      record("applied", { result: out ?? null, vb: versionBefore, va: mediaId != null ? recordVersion(mediaId, db) : null } as { result: unknown });
      return out;
    })();
    return { opId: op.opId, status: "applied", result: result ?? null };
  } catch (e) {
    const status = (e as { status?: number }).status;
    const isClientError = (typeof status === "number" && status >= 400 && status < 500) || (e as { name?: string }).name === "ZodError";
    if (!isClientError) throw e; // transient: no receipt, the device retries later
    const message = /Unknown action/.test((e as Error).message) ? `Rejected: unknown action (${op.action}).` : `Rejected: ${(e as Error).message.slice(0, 300)}`;
    record("rejected", { message });
    return { opId: op.opId, status: "rejected", message };
  }
}

export function applyBatch(ops: SyncOp[], run: Runner, db: DB = getDb()): SyncOutcome[] {
  // In order: a device's ops often build on each other (episode 5, then 6).
  return ops.map((op) => applyOp(op, run, db));
}

/** Recent receipts for the sync history panel (no argument payloads). */
export function recentReceipts(limit = 50, db: DB = getDb()) {
  return db.prepare(`SELECT op_id AS opId, device_id AS deviceId, action, status, received_at AS receivedAt FROM sync_receipt ORDER BY received_at DESC LIMIT ?`).all(Math.min(200, Math.max(1, limit)));
}

/** Receipts only guard against replays; keep 90 days. */
export function pruneReceipts(db: DB = getDb(), days = 90) {
  return db.prepare(`DELETE FROM sync_receipt WHERE received_at < ?`).run(new Date(Date.now() - days * 86400_000).toISOString()).changes;
}

/** Minimal, explicitly requested offline copy of some titles: title, poster, progress, next step. */
export function offlineLibrary(ids: number[], db: DB = getDb()) {
  const uniq = [...new Set(ids)].filter((x) => Number.isInteger(x) && x > 0).slice(0, 200);
  return uniq.flatMap((id) => {
    const m = db.prepare(`SELECT id, uid, title, type, year, poster_url FROM media WHERE id = ?`).get(id) as { id: number; uid: string; title: string; type: string; year: number | null; poster_url: string | null } | undefined;
    if (!m) return [];
    const r = db.prepare(`SELECT rating, status FROM review WHERE media_id = ?`).get(id) as { rating: number | null; status: string | null } | undefined;
    let next: { kind: "episode" | "unit"; id: number; label: string } | null = null;
    let done = 0, total = 0;
    if (m.type === "tv" || m.type === "anime") {
      const eps = db
        .prepare(`SELECT e.id, e.number, s.season_number, s.label, COALESCE(a.state, 'unwatched') state FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = ? AND s.kind IN ('season','cour') ORDER BY s.position, e.number`)
        .all(id) as { id: number; number: number; season_number: number | null; label: string | null; state: string }[];
      total = eps.length;
      done = eps.filter((e) => e.state !== "unwatched").length;
      const n = eps.find((e) => e.state === "unwatched");
      if (n) next = { kind: "episode", id: n.id, label: n.season_number != null ? `S${n.season_number} · E${n.number}` : `${n.label ?? "Episode"} ${n.number}` };
    } else if (m.type === "book" || m.type === "manga" || m.type === "comic") {
      const all = db
        .prepare(`SELECT u.id, u.kind, u.number, COALESCE(k.state, 'unread') state FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = ? AND COALESCE(u.continuity, 'main') = 'main' AND u.kind IN ('chapter','issue','volume') ORDER BY u.sort_key`)
        .all(id) as { id: number; kind: string; number: string; state: string }[];
      // Track one granularity: chapters if there are any, else issues, else volumes.
      const unitKind = ["chapter", "issue", "volume"].find((k) => all.some((u) => u.kind === k));
      const units = all.filter((u) => u.kind === unitKind);
      total = units.length;
      done = units.filter((u) => u.state !== "unread").length;
      const n = units.find((u) => u.state === "unread");
      if (n) next = { kind: "unit", id: n.id, label: `${n.kind[0].toUpperCase()}${n.kind.slice(1)} ${n.number}` };
    }
    return [{
      id: m.id, uid: m.uid, title: m.title, type: m.type, year: m.year,
      poster: m.poster_url ? (m.poster_url.startsWith("/api/uploads/") ? m.poster_url : `/api/poster?src=${encodeURIComponent(m.poster_url)}`) : null,
      rating: r?.rating ?? null, status: r?.status ?? null, done, total, next, version: recordVersion(id, db), savedAt: nowIso(),
    }];
  });
}
export type OfflineItem = ReturnType<typeof offlineLibrary>[number];
