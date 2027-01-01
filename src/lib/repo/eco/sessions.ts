import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, mediaRef, newUid, now, one, requireKind, touchMedia, type Row } from "./util";
import { currentRun, updateRun } from "./runs";

/**
 * Sessions: time actually spent playing, reading or listening, recorded by a timer or entered by
 * hand. Only recorded minutes are summed anywhere; nothing here is ever estimated from pages or
 * progress. A timer is a session with no end yet, so it survives reloads and restarts.
 */
export type SessionKind = "play" | "read" | "listen" | "watch";
export interface Session {
  id: number;
  uid: string;
  mediaId: number;
  runId: number | null;
  kind: SessionKind;
  startedAt: string | null;
  endedAt: string | null;
  durationMin: number | null;
  fromPos: number | null;
  toPos: number | null;
  unit: string | null;
  note: string;
  spaceId: number | null;
  alsoPersonal: boolean;
  source: "manual" | "timer" | "import" | "backup";
  running: boolean;
  updatedAt: string;
}
const mapSession = (r: Row): Session => {
  const c = camel(r) as unknown as Session & { createdAt?: string };
  delete c.createdAt;
  return { ...c, alsoPersonal: Boolean(r.also_personal), running: r.source === "timer" && r.ended_at == null };
};
export const sessionsFor = (mediaId: number, db = getDb(), limit = 200): Session[] =>
  all(db, `SELECT * FROM activity_session WHERE media_id = ? ORDER BY COALESCE(started_at, created_at) DESC LIMIT ?`, mediaId, limit).map(mapSession);
export const runningTimers = (db = getDb()): (Session & { title: string; type: string })[] =>
  all(db, `SELECT s.*, m.title, m.type FROM activity_session s JOIN media m ON m.id = s.media_id WHERE s.source = 'timer' AND s.ended_at IS NULL ORDER BY s.started_at`).map((r) => ({ ...mapSession(r), title: String(r.title), type: String(r.type) }));
export function getSession(id: number, db = getDb()): Session {
  const r = one(db, `SELECT * FROM activity_session WHERE id = ?`, id);
  if (!r) throw new RepoError("not_found", "That session no longer exists.");
  return mapSession(r);
}

const SESSION_KINDS = ["game", "book", "manga", "comic"] as const;
const kindFor = (type: string, listen?: boolean): SessionKind => (type === "game" ? "play" : listen ? "listen" : "read");

export interface SessionInput {
  runId?: number | null;
  startedAt?: string | null;
  endedAt?: string | null;
  durationMin?: number | null;
  fromPos?: number | null;
  toPos?: number | null;
  unit?: string | null;
  note?: string;
  spaceId?: number | null;
  /** For a shared session: also count it on your own progress (default yes). */
  alsoPersonal?: boolean;
  listen?: boolean;
}

function isoTime(s: string | null | undefined): string | null {
  if (s == null || s === "") return null;
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new RepoError("invalid", "Bad time.");
  return new Date(t).toISOString();
}

/**
 * Log a session by hand. If it moves your position (toPos) and counts personally, the run's
 * position follows: you said you got that far. Returns the session (undo = delete it).
 */
export function logSession(mediaId: number, input: SessionInput, db = getDb()): Session {
  const m = mediaRef(db, mediaId);
  requireKind(m, SESSION_KINDS, "Sessions");
  const started = isoTime(input.startedAt);
  const ended = isoTime(input.endedAt);
  let duration = input.durationMin ?? null;
  if (duration == null && started && ended) duration = Math.max(0, Math.round((Date.parse(ended) - Date.parse(started)) / 6000) / 10);
  if (duration != null && (duration < 0 || duration > 24 * 60)) throw new RepoError("invalid", "A session lasts between 0 minutes and 24 hours.");
  const id = db.transaction(() => {
    const run = input.runId != null ? input.runId : (currentRun(mediaId, db)?.id ?? null);
    const r = db
      .prepare(`INSERT INTO activity_session (uid, media_id, run_id, kind, started_at, ended_at, duration_min, from_pos, to_pos, unit, note, space_id, also_personal, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'manual',?,?) RETURNING id`)
      .get(newUid(), mediaId, run, kindFor(m.type, input.listen), started ?? (ended ? null : now()), ended, duration, input.fromPos ?? null, input.toPos ?? null, input.unit ?? null, input.note ?? "", input.spaceId ?? null, input.alsoPersonal === false ? 0 : 1, now(), now()) as { id: number };
    if (run != null && input.toPos != null && input.alsoPersonal !== false) updateRun(run, { position: input.toPos }, undefined, db);
    db.prepare(`UPDATE review SET last_watched_at = ? WHERE media_id = ?`).run(now(), mediaId);
    touchMedia(db, mediaId);
    audit(db, "log_session", "media", mediaId, { minutes: duration });
    return r.id;
  })();
  return getSession(id, db);
}

/** Start a timer (one per title at a time). */
export function startTimer(mediaId: number, opts: { listen?: boolean; spaceId?: number | null } = {}, db = getDb()): Session {
  const m = mediaRef(db, mediaId);
  requireKind(m, SESSION_KINDS, "Timers");
  const running = one(db, `SELECT id FROM activity_session WHERE media_id = ? AND source = 'timer' AND ended_at IS NULL`, mediaId);
  if (running) return getSession(Number(running.id), db);
  const run = currentRun(mediaId, db)?.id ?? null;
  const r = db
    .prepare(`INSERT INTO activity_session (uid, media_id, run_id, kind, started_at, space_id, source, created_at, updated_at) VALUES (?,?,?,?,?,?,'timer',?,?) RETURNING id`)
    .get(newUid(), mediaId, run, kindFor(m.type, opts.listen), now(), opts.spaceId ?? null, now(), now()) as { id: number };
  audit(db, "start_timer", "media", mediaId, null);
  return getSession(r.id, db);
}

/** Stop a timer: its duration is the real elapsed time (optionally minus paused minutes you state). */
export function stopTimer(sessionId: number, opts: { toPos?: number | null; note?: string; pausedMin?: number } = {}, db = getDb()): Session {
  const s = getSession(sessionId, db);
  if (!s.running) return s;
  const end = now();
  const minutes = Math.max(0, Math.round(((Date.parse(end) - Date.parse(s.startedAt!)) / 60000 - (opts.pausedMin ?? 0)) * 10) / 10);
  db.transaction(() => {
    db.prepare(`UPDATE activity_session SET ended_at = ?, duration_min = ?, to_pos = COALESCE(?, to_pos), note = COALESCE(?, note), updated_at = ? WHERE id = ?`).run(end, Math.min(minutes, 24 * 60), opts.toPos ?? null, opts.note ?? null, end, sessionId);
    if (s.runId != null && opts.toPos != null) updateRun(s.runId, { position: opts.toPos }, undefined, db);
    db.prepare(`UPDATE review SET last_watched_at = ? WHERE media_id = ?`).run(end, s.mediaId);
    touchMedia(db, s.mediaId);
  })();
  return getSession(sessionId, db);
}

export function updateSession(id: number, patch: Partial<Pick<SessionInput, "durationMin" | "note" | "startedAt" | "fromPos" | "toPos">>, db = getDb()): { before: Session; after: Session } {
  const before = getSession(id, db);
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.durationMin !== undefined) {
    if (patch.durationMin != null && (patch.durationMin < 0 || patch.durationMin > 24 * 60)) throw new RepoError("invalid", "A session lasts between 0 minutes and 24 hours.");
    sets.push("duration_min = ?"), vals.push(patch.durationMin);
  }
  if (patch.note !== undefined) sets.push("note = ?"), vals.push(patch.note);
  if (patch.startedAt !== undefined) sets.push("started_at = ?"), vals.push(isoTime(patch.startedAt));
  if (patch.fromPos !== undefined) sets.push("from_pos = ?"), vals.push(patch.fromPos);
  if (patch.toPos !== undefined) sets.push("to_pos = ?"), vals.push(patch.toPos);
  if (!sets.length) return { before, after: before };
  db.transaction(() => {
    // Corrections keep the original value, so they can be reversed.
    const rec = db.prepare(`INSERT INTO activity_edit (at, source, source_id, field, before, after) VALUES (?, 'session', ?, ?, ?, ?)`);
    for (const k of Object.keys(patch)) rec.run(now(), before.uid, k, JSON.stringify((before as unknown as Row)[k] ?? null), JSON.stringify((patch as Row)[k] ?? null));
    db.prepare(`UPDATE activity_session SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...vals, now(), id);
  })();
  return { before, after: getSession(id, db) };
}

export function deleteSession(id: number, db = getDb()): Session | null {
  const r = one(db, `SELECT * FROM activity_session WHERE id = ?`, id);
  if (!r) return null;
  const s = mapSession(r);
  db.prepare(`DELETE FROM activity_session WHERE id = ?`).run(id);
  audit(db, "delete_session", "media", s.mediaId, { uid: s.uid, minutes: s.durationMin });
  return s;
}

/** Put a deleted session back exactly (undo of delete), same uid and times. */
export function restoreSession(s: Session, db = getDb()): Session {
  if (one(db, `SELECT 1 FROM activity_session WHERE uid = ?`, s.uid)) return getSession(Number(one(db, `SELECT id FROM activity_session WHERE uid = ?`, s.uid)!.id), db);
  mediaRef(db, s.mediaId);
  const runOk = s.runId != null && one(db, `SELECT 1 FROM run WHERE id = ?`, s.runId);
  const spaceOk = s.spaceId != null && one(db, `SELECT 1 FROM space WHERE id = ?`, s.spaceId);
  const r = db
    .prepare(`INSERT INTO activity_session (uid, media_id, run_id, kind, started_at, ended_at, duration_min, from_pos, to_pos, unit, note, space_id, also_personal, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .get(s.uid, s.mediaId, runOk ? s.runId : null, s.kind, s.startedAt, s.endedAt, s.durationMin, s.fromPos, s.toPos, s.unit, s.note, spaceOk ? s.spaceId : null, s.alsoPersonal ? 1 : 0, s.source, now(), s.updatedAt) as { id: number };
  return getSession(r.id, db);
}
