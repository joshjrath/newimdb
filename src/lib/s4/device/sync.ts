import crypto from "node:crypto";
import { z } from "zod";
import { getDb, nowIso, type DB } from "../../db";
import { OFFLINE_ACTIONS, type SyncOp, type SyncOutcome, type SyncResolution } from "../contracts";

/**
 * Offline replay (Quick Capture made on a device while offline, sent when it's back).
 *
 * - Server authoritative. Each op carries a device-generated opId and a receipt per opId records
 *   what REALLY happened to it: applied, rejected or conflict (and, for a conflict, how it was
 *   resolved). Sending the same op again returns that recorded outcome and changes nothing:
 *     applied                 → "duplicate" (with the original result; safe to mark synced)
 *     rejected                → "rejected" again, same reason (never described as saved)
 *     conflict, unresolved    → "conflict" again, with the server's CURRENT state
 *     conflict, kept server   → "resolved" (nothing of the op was applied)
 *     conflict, applied mine  → "duplicate" (the deliberate resolution was applied once)
 * - The same op id with different content is refused (never applied).
 * - Only OFFLINE_ACTIONS are accepted (nothing destructive can be queued).
 * - Every op must name its exact target, pinned when it was captured: the episode, chapter or
 *   timer. One without a pinned target is a conflict for you to settle, never applied to whatever
 *   happens to be "next" when it arrives.
 * - Replacements (a rating) must carry the version the device last saw (baseVersion, or the
 *   rating it saw as baseRating). If the record changed since, or the op carries no version at
 *   all, it is a conflict: nothing is applied and the server's current state is returned. There
 *   is no silent last-write-wins.
 * - Check, apply and receipt happen in one IMMEDIATE transaction, so two devices sending at once
 *   are serialised: the second sees the first's change.
 * - Receipts are personal records (backed up and restored, never pruned): after a restore, a
 *   device resending an op gets its real outcome instead of applying it a second time.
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
export const syncStatusSchema = z.object({ opIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{8,80}$/)).min(1).max(200) }).strict();
export const syncResolveSchema = z
  .object({
    opId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/),
    choice: z.enum(["server", "mine", "acknowledge"]),
    /** For "mine": the op exactly as queued (checked against the receipt), and the version you looked at. */
    op: z.object({ action: z.string().max(40), args: z.record(z.string(), z.unknown()) }).strict().optional(),
    seenVersion: z.string().max(200).nullable().optional(),
    /** For an op that had no pinned target: the episode/chapter/timer you chose (the server's suggestion). */
    target: z.object({ episodeId: z.number().int().positive().optional(), unitId: z.number().int().positive().optional(), sessionId: z.number().int().positive().optional() }).strict().optional(),
  })
  .strict();
export type ResolveInput = z.infer<typeof syncResolveSchema>;

/** Actions that only add something new (a log entry, a note): a changed record is not a conflict. */
const APPEND_ONLY = new Set(["capture.logMovie", "capture.moment", "capture.note", "capture.watchlist"]);

export type Runner = (action: string, args: unknown) => unknown;

export const hashArgs = (action: string, args: unknown) => crypto.createHash("sha256").update(action + "\u0000" + stableJson(args)).digest("hex");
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

/** Why an op is a conflict: decides what you can do about it. */
export type ConflictKind =
  | "version" //    a replacement whose record changed since the device saw it → keep server, or apply yours deliberately
  | "unversioned" // a replacement sent with no version at all → keep server, or apply yours deliberately
  | "unpinned" //   no exact episode/chapter/timer named → keep server, or apply to the one you choose
  | "taken" //      the exact episode/chapter was already marked (another device got there first) → nothing to apply
  | "missing"; //   the title/episode/chapter no longer exists → nothing to apply

type Suggestion = { target: { episodeId?: number; unitId?: number; sessionId?: number }; label: string };

function serverState(mediaId: number | null, db: DB) {
  if (mediaId == null) return null;
  const m = db.prepare(`SELECT id, title, type FROM media WHERE id = ?`).get(mediaId) as { id: number; title: string; type: string } | undefined;
  if (!m) return null;
  const r = db.prepare(`SELECT rating, status, updated_at FROM review WHERE media_id = ?`).get(mediaId) as { rating: number | null; status: string | null; updated_at: string } | undefined;
  return { mediaId: m.id, title: m.title, type: m.type, rating: r?.rating ?? null, status: r?.status ?? null, updatedAt: r?.updated_at ?? null, version: recordVersion(mediaId, db) };
}

/** The exact target the server would suggest for an op that didn't pin one (shown, never applied by itself). */
function suggestionFor(action: string, mediaId: number, db: DB): Suggestion | null {
  if (action === "capture.nextEpisode") {
    const e = db
      .prepare(`SELECT e.id, e.number, s.season_number FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = ? AND s.kind IN ('season','cour') AND COALESCE(a.state,'unwatched') = 'unwatched' ORDER BY s.position, e.number LIMIT 1`)
      .get(mediaId) as { id: number; number: number; season_number: number | null } | undefined;
    return e ? { target: { episodeId: e.id }, label: e.season_number != null ? `S${e.season_number} · E${e.number}` : `Episode ${e.number}` } : null;
  }
  if (action === "capture.nextUnit") {
    const u = db
      .prepare(`SELECT u.id, u.kind, u.number FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = ? AND COALESCE(u.continuity,'main') = 'main' AND u.kind IN ('chapter','issue','volume') AND COALESCE(k.state,'unread') = 'unread' ORDER BY u.sort_key LIMIT 1`)
      .get(mediaId) as { id: number; kind: string; number: string } | undefined;
    return u ? { target: { unitId: u.id }, label: `${u.kind[0].toUpperCase()}${u.kind.slice(1)} ${u.number}` } : null;
  }
  if (action === "capture.session") {
    const t = db.prepare(`SELECT id FROM activity_session WHERE media_id = ? AND source = 'timer' AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`).get(mediaId) as { id: number } | undefined;
    return t ? { target: { sessionId: t.id }, label: "the running timer" } : null;
  }
  return null;
}

/** The server side of a conflict, as the device shows it: current state plus what you can do. */
function conflictServer(kind: ConflictKind | undefined, action: string, mediaId: number | null, db: DB) {
  const st = serverState(mediaId, db);
  if (!st) return null;
  const suggestion = kind === "unpinned" && mediaId != null ? suggestionFor(action, mediaId, db) : null;
  const canApplyMine = kind === "version" || kind === "unversioned" || (kind === "unpinned" && suggestion != null);
  return { ...st, kind: kind ?? null, canApplyMine, suggestion };
}

const targetMedia = (args: Record<string, unknown>) => (Number.isInteger(args.mediaId) && (args.mediaId as number) > 0 ? (args.mediaId as number) : null);
const pinned = (v: unknown) => Number.isInteger(v) && (v as number) > 0;

/**
 * Why an op must not be applied, or null.
 *  - next episode / next chapter: the op must name the exact episode/unit (pinned at capture). If
 *    it's already marked on the server (another device got there first), applying could overwrite
 *    its date or rating: conflict. If it names none: conflict (you choose).
 *  - finishing a timer must name the timer.
 *  - a rating (replacement) must still be at the version the device saw, following this device's
 *    own already-applied ops (so several captures on one title, queued offline in a row, don't
 *    conflict with each other). With only baseRating, the action compares values itself. With
 *    neither: conflict (no version means no way to tell it isn't overwriting something newer).
 *  - append-only captures (a log entry, a note, a moment, a watchlist add, a logged session):
 *    never a conflict.
 */
function detectConflict(op: SyncOp, mediaId: number | null, db: DB): { kind: ConflictKind; message: string } | null {
  if (mediaId == null) return APPEND_ONLY.has(op.action) ? null : { kind: "missing", message: "This change doesn't say which title it's for. Nothing was changed." };
  if (!db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(mediaId)) return { kind: "missing", message: "That title no longer exists. Nothing was changed." };
  if (APPEND_ONLY.has(op.action)) return null;
  if (op.action === "capture.nextEpisode") {
    if (!pinned(op.args.episodeId)) return { kind: "unpinned", message: "This change didn't say exactly which episode you watched, so it wasn't applied. Choose the episode." };
    const e = db.prepare(`SELECT COALESCE(a.state, 'unwatched') state, e.number FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE e.id = ? AND s.media_id = ?`).get(op.args.episodeId, mediaId) as { state: string; number: number } | undefined;
    if (!e) return { kind: "missing", message: "That episode isn't part of this title any more. Nothing was changed." };
    if (e.state !== "unwatched") return { kind: "taken", message: `Episode ${e.number} was already marked ${e.state} (on another device or here). Nothing was overwritten.` };
    return null;
  }
  if (op.action === "capture.nextUnit") {
    if (!pinned(op.args.unitId)) return { kind: "unpinned", message: "This change didn't say exactly which chapter you read, so it wasn't applied. Choose the chapter." };
    const u = db.prepare(`SELECT COALESCE(k.state, 'unread') state, u.number FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.id = ? AND u.media_id = ?`).get(op.args.unitId, mediaId) as { state: string; number: string } | undefined;
    if (!u) return { kind: "missing", message: "That chapter isn't part of this title any more. Nothing was changed." };
    if (u.state !== "unread") return { kind: "taken", message: `${u.number} was already marked ${u.state}. Nothing was overwritten.` };
    return null;
  }
  if (op.action === "capture.session") {
    if (op.args.op === "finish" && !pinned(op.args.sessionId)) return { kind: "unpinned", message: "This didn't say which timer to stop, so nothing was stopped. Choose the timer." };
    return null; // start/log add a session; finishing a named timer is checked by the action
  }
  if (op.action === "capture.rate") {
    if (!op.baseVersion) {
      if (Object.prototype.hasOwnProperty.call(op.args, "baseRating")) return null; // the action compares the rating it saw
      return { kind: "unversioned", message: "This rating was saved without knowing what the server had, so it wasn't applied. Choose which rating to keep." };
    }
    const now = recordVersion(mediaId, db);
    let seen: string = op.baseVersion;
    const chain = ownTransitions(op.deviceId, db);
    for (let i = 0; i < 500 && seen !== now && chain.has(seen); i++) seen = chain.get(seen)!;
    if (seen === now) return null;
    const title = (db.prepare(`SELECT title FROM media WHERE id = ?`).get(mediaId) as { title: string }).title;
    return { kind: "version", message: `“${title}” changed on another device or here since you went offline. Nothing was overwritten.` };
  }
  return null;
}

/** Version transitions produced by this device's own applied ops and deliberate resolutions. */
function ownTransitions(deviceId: string, db: DB): Map<string, string> {
  const rows = db.prepare(`SELECT result FROM sync_receipt WHERE device_id = ? AND (status = 'applied' OR resolution = 'mine') ORDER BY received_at DESC LIMIT 2000`).all(deviceId) as { result: string | null }[];
  const m = new Map<string, string>();
  for (const r of rows.reverse()) {
    const v = parse(r.result) as { vb?: string | null; va?: string | null; resolved?: { vb?: string | null; va?: string | null } };
    for (const t of [v, v.resolved ?? {}]) if (t.vb && t.va && t.vb !== t.va) m.set(t.vb, t.va);
  }
  return m;
}

function parse(s: string | null): Record<string, unknown> {
  try {
    const v = s ? JSON.parse(s) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

interface ReceiptRow { op_id: string; device_id: string; action: string; args_hash: string; status: string; result: string | null; received_at: string; resolved_at: string | null; resolution: string | null; media_id: number | null }
const getReceipt = (opId: string, db: DB) => db.prepare(`SELECT op_id, device_id, action, args_hash, status, result, received_at, resolved_at, resolution, media_id FROM sync_receipt WHERE op_id = ?`).get(opId) as ReceiptRow | undefined;
const receiptMedia = (r: ReceiptRow) => r.media_id ?? ((parse(r.result).server as { mediaId?: number } | null)?.mediaId ?? null);
/** Written by /api/sync (src: "sync") rather than by a capture action's own online attempt. */
const bySync = (r: ReceiptRow) => parse(r.result).src === "sync";

/** The outcome a repeated op gets: its real, recorded outcome (see the header). */
export function receiptOutcome(r: ReceiptRow, db: DB = getDb()): SyncOutcome {
  const saved = parse(r.result) as { message?: string; result?: unknown; kind?: ConflictKind; resolved?: { result?: unknown } };
  const base = { opId: r.op_id };
  if (r.status === "applied") return { ...base, status: "duplicate", message: "Already saved to the server.", result: saved.result ?? null };
  if (r.status === "rejected")
    return { ...base, status: "rejected", message: saved.message || "The server didn't apply this change.", resolution: (r.resolution as SyncResolution | null) ?? null };
  // conflict
  if (r.resolved_at && r.resolution === "mine") return { ...base, status: "duplicate", resolution: "mine", message: "Applied when you resolved the conflict.", result: saved.resolved?.result ?? null };
  if (r.resolved_at) return { ...base, status: "resolved", resolution: (r.resolution as SyncResolution) ?? "server", message: "Resolved: the server's version was kept. Nothing from this change was applied." };
  return { ...base, status: "conflict", message: saved.message || "This change conflicts with the server.", server: conflictServer(saved.kind, r.action, receiptMedia(r), db) };
}

/** Is this thrown error the op's own fault (reject it) rather than a transient server fault (retry)? */
function clientError(e: unknown): boolean {
  const status = (e as { status?: number }).status;
  return (typeof status === "number" && status >= 400 && status < 500) || (e as { name?: string }).name === "ZodError";
}
const rejectMessage = (e: unknown, action: string) => (/Unknown action/.test((e as Error).message) ? `Rejected: unknown action (${action}).` : `Rejected: ${(e as Error).message.slice(0, 300)}`);

/** What a capture action said about its own attempt, when it returns a CaptureResult. */
function actionStatus(out: unknown): { status: string; message?: string; server?: unknown } | null {
  if (out && typeof out === "object" && typeof (out as { status?: unknown }).status === "string") return out as { status: string; message?: string };
  return null;
}

class Rollback extends Error {
  constructor(public value: SyncOutcome) {
    super("rollback");
  }
}

/** Apply one op. Never throws for a bad op; transient server faults do throw (so the device retries). */
export function applyOp(op: SyncOp, run: Runner, db: DB = getDb()): SyncOutcome {
  return db.transaction((): SyncOutcome => applyOpTx(op, run, db)).immediate();
}

function applyOpTx(op: SyncOp, run: Runner, db: DB): SyncOutcome {
  const argsHash = hashArgs(op.action, op.args);
  const prior = getReceipt(op.opId, db);
  if (prior) {
    if (prior.args_hash === argsHash && prior.action === op.action) return receiptOutcome(prior, db);
    // A receipt written by the capture action itself (Quick Capture's online attempt carried this op
    // id) uses that action's own hash. Let the action compare: it recognises the same change (and
    // reports its recorded status) or refuses different details. It never applies twice.
    if (!bySync(prior) && prior.action === op.action && (OFFLINE_ACTIONS as readonly string[]).includes(op.action)) {
      let out: ReturnType<typeof actionStatus> = null;
      try {
        out = actionStatus(run(op.action, { ...op.args, opId: op.opId, deviceId: op.deviceId }));
      } catch (e) {
        if (!clientError(e)) throw e;
      }
      if (out?.status === "duplicate" || (out?.status === prior.status && prior.status === "conflict")) return receiptOutcome(getReceipt(op.opId, db)!, db);
      if (out?.status === "rejected" && prior.status === "rejected" && !/different details/.test(out.message ?? "")) return receiptOutcome(prior, db);
    }
    return { opId: op.opId, status: "rejected", message: "This operation id was already used for a different change, so this one wasn't applied." };
  }
  const mediaId = targetMedia(op.args);
  const record = (status: "applied" | "conflict" | "rejected", payload: Record<string, unknown>) =>
    db
      .prepare(`INSERT INTO sync_receipt (op_id, device_id, action, args_hash, status, result, received_at, media_id) VALUES (?,?,?,?,?,?,?,?)`)
      .run(op.opId, op.deviceId, op.action, argsHash, status, JSON.stringify({ ...payload, src: "sync", createdAt: op.createdAt }).slice(0, 20_000), nowIso(), mediaId);

  if (!(OFFLINE_ACTIONS as readonly string[]).includes(op.action)) {
    const message = `This action can't be queued offline (${op.action}).`;
    record("rejected", { message });
    return { opId: op.opId, status: "rejected", message };
  }
  const conflict = detectConflict(op, mediaId, db);
  if (conflict) {
    record("conflict", conflict);
    return { opId: op.opId, status: "conflict", message: conflict.message, server: conflictServer(conflict.kind, op.action, mediaId, db) };
  }
  const versionBefore = mediaId != null ? recordVersion(mediaId, db) : null;
  try {
    return db.transaction((): SyncOutcome => {
      // Idempotency is handled here (one receipt per op id); the action itself runs without its own.
      const { opId: _o, deviceId: _d, ...args } = op.args as Record<string, unknown>;
      void _o; void _d;
      const out = run(op.action, args);
      const said = actionStatus(out);
      if (said && (said.status === "conflict" || said.status === "rejected")) {
        // The action itself refused (e.g. the rating it saw changed, the timer was already
        // stopped): undo anything it touched, then record that outcome truthfully.
        const kind: ConflictKind = op.action === "capture.rate" ? "version" : "taken";
        throw new Rollback(
          said.status === "conflict"
            ? { opId: op.opId, status: "conflict", message: said.message ?? "This change conflicts with the server.", server: kind }
            : { opId: op.opId, status: "rejected", message: said.message ?? "The server didn't apply this change." },
        );
      }
      // vb/va let later ops from the same device, queued on top of this one, pass the version check.
      record("applied", { result: out ?? null, vb: versionBefore, va: mediaId != null ? recordVersion(mediaId, db) : null });
      return { opId: op.opId, status: "applied", result: out ?? null };
    })();
  } catch (e) {
    if (e instanceof Rollback) {
      const v = e.value;
      if (v.status === "conflict") {
        const kind = v.server as ConflictKind;
        record("conflict", { kind, message: v.message });
        return { ...v, server: conflictServer(kind, op.action, mediaId, db) };
      }
      record("rejected", { message: v.message });
      return v;
    }
    if (!clientError(e)) throw e; // transient: no receipt, the device retries later
    const message = rejectMessage(e, op.action);
    record("rejected", { message });
    return { opId: op.opId, status: "rejected", message };
  }
}

export function applyBatch(ops: SyncOp[], run: Runner, db: DB = getDb()): SyncOutcome[] {
  // In order: a device's ops often build on each other (episode 5, then 6).
  return ops.map((op) => applyOp(op, run, db));
}

/** The recorded outcome for each op id, without applying anything (devices refresh conflicts with it). */
export function receiptStatus(opIds: string[], db: DB = getDb()): SyncOutcome[] {
  return [...new Set(opIds)].slice(0, 200).map((id) => {
    const r = getReceipt(id, db);
    return r ? receiptOutcome(r, db) : { opId: id, status: "unknown" as const, message: "The server has no record of this change." };
  });
}

/**
 * Settle a conflict (or acknowledge a rejection). Atomic and safe to repeat:
 *  - "server": mark it resolved; nothing of the op is applied.
 *  - "mine": apply the op as a NEW, deliberate change — only if the record is still at the version
 *    you looked at (fresh check inside the same transaction). If it changed again meanwhile, it
 *    stays a conflict and you see the new state. Repeating a completed resolution returns its
 *    recorded outcome and never creates another viewing/reading/gaming record.
 *  - "acknowledge": for a rejected op: you've seen it; the receipt is kept, marked acknowledged.
 */
export function resolveOp(input: ResolveInput, run: Runner, db: DB = getDb()): SyncOutcome {
  return db.transaction((): SyncOutcome => {
    const r = getReceipt(input.opId, db);
    if (!r) return { opId: input.opId, status: "unknown", message: "The server has no record of this change. Send it again from the device." };
    if (r.status === "applied" || r.resolved_at) return receiptOutcome(r, db);
    const settle = (resolution: SyncResolution, extra?: Record<string, unknown>) => {
      const result = extra ? JSON.stringify({ ...parse(r.result), ...extra }).slice(0, 40_000) : r.result;
      db.prepare(`UPDATE sync_receipt SET resolved_at = ?, resolution = ?, result = ? WHERE op_id = ? AND resolved_at IS NULL`).run(nowIso(), resolution, result, r.op_id);
      return receiptOutcome(getReceipt(r.op_id, db)!, db);
    };
    if (r.status === "rejected") {
      if (input.choice === "mine") return { ...receiptOutcome(r, db), message: "A rejected change can't be applied. Export it if you want to keep it, then dismiss it." };
      return settle("acknowledged");
    }
    // conflict
    if (input.choice !== "mine") return settle("server");
    const saved = parse(r.result) as { kind?: ConflictKind };
    const still = (message: string): SyncOutcome => ({ ...receiptOutcome(r, db), message });
    if (!bySync(r)) return still("This conflict came from Quick Capture online; keep the server's version here and capture again if needed.");
    if (!input.op || input.op.action !== r.action || hashArgs(input.op.action, input.op.args) !== r.args_hash) return still("That isn't the change this conflict is about. Nothing was applied.");
    const mediaId = receiptMedia(r);
    const server = conflictServer(saved.kind, r.action, mediaId, db);
    if (!server) return still("That title no longer exists, so there's nothing to apply it to.");
    if (!server.canApplyMine) return still(saved.kind === "taken" ? "That was already recorded on the server; there's nothing more to apply. Keep the server's version." : "There's nothing to apply this change to any more.");
    if (!input.seenVersion || input.seenVersion !== server.version) return still("It changed again on the server since you looked. Nothing was applied — have another look.");
    const { opId: _o, deviceId: _d, baseRating: _b, ...args } = input.op.args as Record<string, unknown>;
    void _o; void _d; void _b;
    if (saved.kind === "unpinned") {
      const want = server.suggestion!.target;
      const got = input.target ?? {};
      if (want.episodeId !== got.episodeId || want.unitId !== got.unitId || want.sessionId !== got.sessionId) return still("Choose the episode, chapter or timer shown. Nothing was applied.");
      Object.assign(args, want);
    }
    const vb = server.version;
    try {
      const out = db.transaction(() => {
        const o = run(r.action, args);
        const said = actionStatus(o);
        if (said && (said.status === "conflict" || said.status === "rejected")) throw new Rollback(still(said.message ?? "The server refused this change."));
        return o;
      })();
      return settle("mine", { resolved: { result: out ?? null, at: nowIso(), vb, va: mediaId != null ? recordVersion(mediaId, db) : null, target: saved.kind === "unpinned" ? args : undefined } });
    } catch (e) {
      if (e instanceof Rollback) return e.value;
      if (!clientError(e)) throw e;
      return still(`Couldn't apply it: ${(e as Error).message.slice(0, 200)}. It's still waiting for you.`);
    }
  }).immediate();
}

const RECEIPT_LABELS: Record<string, string> = {
  "capture.nextEpisode": "Episode watched", "capture.logMovie": "Film logged", "capture.nextUnit": "Chapter read", "capture.session": "Session",
  "capture.rate": "Rating", "capture.watchlist": "Watchlist", "capture.moment": "Moment", "capture.note": "Note",
};

/**
 * Receipts for the sync page, with their real outcomes (no argument payloads). `open` = conflicts
 * and rejections still waiting for you: every unresolved conflict, and rejections of offline
 * replays (a rejection shown to you at the time, online, isn't listed as open).
 */
export function listReceipts(opts: { filter?: "open" | "all"; limit?: number } = {}, db: DB = getDb()) {
  const limit = Math.min(500, Math.max(1, opts.limit ?? 100));
  const where = opts.filter === "open" ? `WHERE r.resolved_at IS NULL AND (r.status = 'conflict' OR (r.status = 'rejected' AND json_extract(r.result, '$.src') = 'sync'))` : "";
  const rows = db
    .prepare(`SELECT r.op_id, r.device_id, r.action, r.args_hash, r.status, r.result, r.received_at, r.resolved_at, r.resolution, r.media_id, m.title FROM sync_receipt r LEFT JOIN media m ON m.id = r.media_id ${where} ORDER BY r.received_at DESC LIMIT ?`)
    .all(limit) as (ReceiptRow & { title: string | null })[];
  return rows.map((r) => {
    const saved = parse(r.result) as { message?: string; kind?: ConflictKind; src?: string };
    const out = r.status === "conflict" && !r.resolved_at ? receiptOutcome(r, db) : null;
    return {
      opId: r.op_id, deviceId: r.device_id, action: r.action, label: RECEIPT_LABELS[r.action] ?? r.action,
      status: r.status as "applied" | "rejected" | "conflict", message: saved.message ?? null, kind: saved.kind ?? null,
      origin: saved.src === "sync" ? ("offline" as const) : ("online" as const),
      receivedAt: r.received_at, resolvedAt: r.resolved_at, resolution: r.resolution as SyncResolution | null,
      mediaId: r.media_id, title: r.title, server: out?.server ?? null,
    };
  });
}
export type ReceiptInfo = ReturnType<typeof listReceipts>[number];

/** Counts for the sync page summary. */
export function receiptSummary(db: DB = getDb()) {
  const q = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  return {
    total: q(`SELECT COUNT(*) n FROM sync_receipt`),
    applied: q(`SELECT COUNT(*) n FROM sync_receipt WHERE status = 'applied'`),
    openConflicts: q(`SELECT COUNT(*) n FROM sync_receipt WHERE status = 'conflict' AND resolved_at IS NULL`),
    openRejected: q(`SELECT COUNT(*) n FROM sync_receipt WHERE status = 'rejected' AND resolved_at IS NULL AND json_extract(result, '$.src') = 'sync'`),
  };
}

/** Recent receipts (kept for compatibility with the Sprint 04 history panel). */
export function recentReceipts(limit = 50, db: DB = getDb()) {
  return listReceipts({ filter: "all", limit }, db).map((r) => ({ opId: r.opId, deviceId: r.deviceId, action: r.action, status: r.status, receivedAt: r.receivedAt, resolution: r.resolution }));
}

/**
 * Receipts are never pruned any more (Sprint 05): they are the record of what happened to each
 * change, and a device (or a restored backup) may resend an op at any time; without its receipt
 * an already-applied op would be applied twice. Kept as a no-op so old callers stay harmless.
 */
export function pruneReceipts(_db?: DB, _days?: number): number {
  void _db; void _days;
  return 0;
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
