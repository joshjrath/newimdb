/**
 * Quick Capture (Sprint 04, track area): the fastest ways to log something, reusing the existing
 * write paths (episodes, reviews, rewatches, units, sessions). Each action can carry an `opId`;
 * replaying the same opId returns the first result and changes nothing (the device area's offline
 * queue relies on this). An opId reused with different arguments is rejected, never applied.
 *
 * Conflicts are explicit, never last-write-wins: a rating sent with `baseRating` (what the device
 * saw) is refused as a conflict if the rating has changed since; a "next episode" sent with the
 * episode the device saw is a no-op when that episode is already watched.
 */
import crypto from "node:crypto";
import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { all, mediaRef, newUid, now, one } from "../../repo/eco/util";
import { getMediaDetail, setAssessment, updateMedia } from "../../repo/media";
import { activePointer, episodeCode } from "../../domain/progress";
import { addRewatch } from "../../repo/rewatches";
import { markUnits, nextUnit, getUnit } from "../../repo/eco/units";
import { logSession, startTimer, stopTimer, runningTimers } from "../../repo/eco/sessions";
import { homeData } from "../../repo/home";
import { timeZoneOf } from "../../analytics/ledger";
import { todayIn } from "../../analytics/time";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";

export type CaptureStatus = "applied" | "duplicate" | "conflict" | "rejected";
export interface CaptureResult<T = unknown> {
  status: CaptureStatus;
  message: string;
  result?: T;
  /** The server's current value, on a conflict. */
  server?: unknown;
  opId?: string;
}
export interface OpMeta {
  opId?: string;
  deviceId?: string;
  /** When the action happened on the device (ISO). Used for the recorded time, never invented. */
  at?: string;
}

const hashArgs = (action: string, args: unknown) => crypto.createHash("sha256").update(action + "\u0000" + JSON.stringify(args, Object.keys((args ?? {}) as object).sort())).digest("hex");

/** Run `fn` at most once per opId. Receipts outlive the op so a late replay is still recognised. */
export function withReceipt<T>(action: string, meta: OpMeta, args: unknown, fn: () => CaptureResult<T>, db: DB = getDb()): CaptureResult<T> {
  if (!meta.opId) return fn();
  const h = hashArgs(action, args);
  return db.transaction(() => {
    const prev = one<{ action: string; args_hash: string; status: CaptureStatus; result: string | null }>(db, `SELECT action, args_hash, status, result FROM sync_receipt WHERE op_id = ?`, meta.opId);
    if (prev) {
      if (prev.action !== action || prev.args_hash !== h) return { status: "rejected" as const, message: "This change was already recorded with different details, so it wasn't applied again.", opId: meta.opId };
      const r = prev.result ? (JSON.parse(prev.result) as CaptureResult<T>) : ({ status: prev.status, message: "" } as CaptureResult<T>);
      return { ...r, status: prev.status === "applied" ? ("duplicate" as const) : prev.status, message: prev.status === "applied" ? "Already saved." : r.message, opId: meta.opId };
    }
    const r = fn();
    if (r.status !== "duplicate")
      db.prepare(`INSERT INTO sync_receipt (op_id, device_id, action, args_hash, status, result, received_at, media_id) VALUES (?,?,?,?,?,?,?,?)`).run(
        meta.opId, (meta.deviceId ?? "web").slice(0, 80), action, h, r.status, JSON.stringify(r).slice(0, 20000), now(),
        Number.isInteger((args as { mediaId?: unknown } | null)?.mediaId) ? (args as { mediaId: number }).mediaId : null,
      );
    return { ...r, opId: meta.opId };
  })();
}

const validAt = (at: string | undefined) => (at && !Number.isNaN(Date.parse(at)) && Date.parse(at) <= Date.now() + 5 * 60_000 ? new Date(at).toISOString() : null);
const today = (db: DB) => todayIn(timeZoneOf(db));

// ---- the actions ---------------------------------------------------------------------------

/** Mark the next episode watched (or the one the device saw as next). */
export function captureNextEpisode(a: { mediaId: number; episodeId?: number } & OpMeta, db: DB = getDb()): CaptureResult {
  return withReceipt("capture.nextEpisode", a, { mediaId: a.mediaId, episodeId: a.episodeId ?? null }, (): CaptureResult => {
    const m = mediaRef(db, a.mediaId);
    if (m.type !== "tv" && m.type !== "anime") throw new RepoError("invalid", "Episodes are only for shows and anime.");
    const detail = getMediaDetail(a.mediaId, db)!;
    const eps = detail.segments.flatMap((s) => s.episodes.map((e) => ({ e, s })));
    const target = a.episodeId ? eps.find((x) => x.e.id === a.episodeId) : (() => {
      const p = activePointer(detail.segments);
      return p.nextEpisode ? eps.find((x) => x.e.id === p.nextEpisode!.id) : undefined;
    })();
    if (!target) return { status: "rejected", message: a.episodeId ? "That episode isn't part of this title." : "You're caught up: there's no next episode to mark." };
    const code = episodeCode(target.s, target.e);
    if (target.e.state === "watched") return { status: "applied", message: `${code} was already watched.`, result: { episodeId: target.e.id, code, alreadyWatched: true } };
    setAssessment(a.mediaId, target.e.id, { state: "watched" }, db);
    const at = validAt(a.at);
    if (at) db.prepare(`UPDATE episode_assessment SET watched_at = ? WHERE episode_id = ?`).run(at, target.e.id);
    return { status: "applied", message: `Marked ${code} watched.`, result: { episodeId: target.e.id, code } };
  }, db);
}

/**
 * Log a film. The first time, it becomes your watch (date, rating, Completed). After that, a new
 * watch is a rewatch: your first watch date and rating are never overwritten.
 */
export function captureLogMovie(a: { mediaId: number; watchedOn?: string; rating?: number | null; theater?: boolean } & OpMeta, db: DB = getDb()): CaptureResult {
  return withReceipt("capture.logMovie", a, { mediaId: a.mediaId, watchedOn: a.watchedOn ?? null, rating: a.rating ?? null, theater: !!a.theater }, (): CaptureResult => {
    const m = mediaRef(db, a.mediaId);
    if (m.type !== "movie") throw new RepoError("invalid", "Only films are logged this way.");
    const when = a.watchedOn ?? (validAt(a.at) ? validAt(a.at)!.slice(0, 10) : today(db));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(when)) throw new RepoError("invalid", "Bad date.");
    const r = one<{ watched_on: string | null; rating: number | null; status: string | null }>(db, `SELECT watched_on, rating, status FROM review WHERE media_id = ?`, a.mediaId);
    const version = one<{ version: number }>(db, `SELECT version FROM media WHERE id = ?`, a.mediaId)!.version;
    if (!r?.watched_on) {
      updateMedia(a.mediaId, { version, review: { watchedOn: when, status: "completed", ...(a.rating != null ? { rating: a.rating } : {}), ...(a.theater ? { watchedIn: "theater" } : {}) } }, db);
      return { status: "applied", message: `Logged ${m.title} on ${when}.`, result: { first: true, watchedOn: when } };
    }
    const id = addRewatch(a.mediaId, { watchedOn: when, rating: a.rating ?? null, watchedIn: a.theater ? "theater" : null }, db);
    return { status: "applied", message: `Logged a rewatch of ${m.title} on ${when}. Your first watch is unchanged.`, result: { first: false, rewatchId: id, watchedOn: when } };
  }, db);
}

/** Mark the next chapter/issue/volume read (or the unit the device saw as next). */
export function captureNextUnit(a: { mediaId: number; unitId?: number } & OpMeta, db: DB = getDb()): CaptureResult {
  return withReceipt("capture.nextUnit", a, { mediaId: a.mediaId, unitId: a.unitId ?? null }, (): CaptureResult => {
    mediaRef(db, a.mediaId);
    const u = a.unitId ? getUnit(a.unitId, db) : nextUnit(a.mediaId, db);
    if (!u || u.mediaId !== a.mediaId) return { status: "rejected", message: a.unitId ? "That chapter isn't part of this title." : "Nothing left to read here, or no chapters are set up yet." };
    const label = `${u.kind[0].toUpperCase()}${u.kind.slice(1)} ${u.number}`;
    if (u.state === "read") return { status: "applied", message: `${label} was already read.`, result: { unitId: u.id, alreadyRead: true } };
    markUnits([u.id], { state: "read" }, db);
    const at = validAt(a.at);
    if (at) db.prepare(`UPDATE reading_mark SET read_at = ? WHERE unit_id = ?`).run(at, u.id);
    return { status: "applied", message: `Marked ${label} read.`, result: { unitId: u.id, label } };
  }, db);
}

/** Start or finish a timed session, or log minutes you already spent. Recorded time only. */
export function captureSession(a: { mediaId: number; op: "start" | "finish" | "log"; sessionId?: number; durationMin?: number; listen?: boolean; note?: string } & OpMeta, db: DB = getDb()): CaptureResult {
  return withReceipt("capture.session", a, { mediaId: a.mediaId, op: a.op, sessionId: a.sessionId ?? null, durationMin: a.durationMin ?? null, listen: !!a.listen }, (): CaptureResult => {
    const m = mediaRef(db, a.mediaId);
    if (a.op === "start") {
      const running = runningTimers(db).find((t) => t.mediaId === a.mediaId);
      if (running) return { status: "applied", message: `A timer for ${m.title} is already running.`, result: { sessionId: running.id, alreadyRunning: true } };
      const s = startTimer(a.mediaId, { listen: a.listen }, db);
      return { status: "applied", message: `Timer started for ${m.title}.`, result: { sessionId: s.id } };
    }
    if (a.op === "finish") {
      const running = a.sessionId ? runningTimers(db).find((t) => t.id === a.sessionId) : runningTimers(db).find((t) => t.mediaId === a.mediaId);
      if (!running) return { status: "conflict", message: "That timer was already stopped (perhaps on another device).", server: null };
      const s = stopTimer(running.id, { note: a.note }, db);
      return { status: "applied", message: `Saved ${Math.round(s.durationMin ?? 0)} min of ${m.title}.`, result: { sessionId: s.id, durationMin: s.durationMin } };
    }
    if (!(a.durationMin != null && a.durationMin > 0 && a.durationMin <= 1440)) throw new RepoError("invalid", "Enter the minutes you spent (1–1440).");
    const at = validAt(a.at);
    const s = logSession(a.mediaId, { durationMin: a.durationMin, note: a.note ?? "", listen: a.listen, ...(at ? { startedAt: at } : {}) }, db);
    return { status: "applied", message: `Logged ${a.durationMin} min of ${m.title}.`, result: { sessionId: s.id } };
  }, db);
}

/** Rate a title. With `baseRating`, a rating changed elsewhere since is a conflict (nothing changes). */
export function captureRate(a: { mediaId: number; rating: number | null; baseRating?: number | null } & OpMeta, db: DB = getDb()): CaptureResult {
  return withReceipt("capture.rate", a, { mediaId: a.mediaId, rating: a.rating, baseRating: a.baseRating === undefined ? "none" : a.baseRating }, (): CaptureResult => {
    const m = mediaRef(db, a.mediaId);
    const cur = one<{ rating: number | null }>(db, `SELECT rating FROM review WHERE media_id = ?`, a.mediaId)?.rating ?? null;
    if (a.baseRating !== undefined && cur !== a.baseRating && cur !== a.rating)
      return { status: "conflict", message: `${m.title} was rated ${cur ?? "nothing"} somewhere else since. Nothing was changed: choose which rating to keep.`, server: { rating: cur } };
    if (cur === a.rating) return { status: "applied", message: "Rating unchanged.", result: { rating: cur } };
    const version = one<{ version: number }>(db, `SELECT version FROM media WHERE id = ?`, a.mediaId)!.version;
    updateMedia(a.mediaId, { version, review: { rating: a.rating } }, db);
    return { status: "applied", message: a.rating == null ? `Cleared your rating of ${m.title}.` : `Rated ${m.title} ${a.rating}★.`, result: { rating: a.rating, previous: cur } };
  }, db);
}

/** Put a title on your watchlist (status "plan"). A title you're already into is left alone. */
export function captureWatchlist(a: { mediaId: number } & OpMeta, db: DB = getDb()): CaptureResult {
  return withReceipt("capture.watchlist", a, { mediaId: a.mediaId }, (): CaptureResult => {
    const m = mediaRef(db, a.mediaId);
    const st = one<{ status: string | null }>(db, `SELECT status FROM review WHERE media_id = ?`, a.mediaId)?.status ?? null;
    if (st && st !== "plan") return { status: "applied", message: `${m.title} is already in your library (${st.replace("_", " ")}); nothing changed.`, result: { status: st, unchanged: true } };
    if (st === "plan") return { status: "applied", message: `${m.title} is already on your list.`, result: { status: st, unchanged: true } };
    const version = one<{ version: number }>(db, `SELECT version FROM media WHERE id = ?`, a.mediaId)!.version;
    updateMedia(a.mediaId, { version, review: { status: "plan" } }, db);
    return { status: "applied", message: `Added ${m.title} to your list.`, result: { status: "plan" } };
  }, db);
}

/** Save a moment in seconds: a title, optionally the episode/chapter and a line. */
export function captureMoment(a: { mediaId: number; title: string; episodeId?: number; unitId?: number; description?: string; timestampSec?: number; favorite?: boolean } & OpMeta, db: DB = getDb()): CaptureResult {
  return withReceipt("capture.moment", a, { mediaId: a.mediaId, title: a.title, episodeId: a.episodeId ?? null, unitId: a.unitId ?? null, description: a.description ?? "", timestampSec: a.timestampSec ?? null }, (): CaptureResult => {
    mediaRef(db, a.mediaId);
    const title = a.title.trim().slice(0, 200);
    if (!title) throw new RepoError("invalid", "Give the moment a name.");
    let segmentId: number | null = null;
    if (a.episodeId) {
      const e = one<{ segment_id: number; media_id: number }>(db, `SELECT e.segment_id, s.media_id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?`, a.episodeId);
      if (!e || e.media_id !== a.mediaId) throw new RepoError("invalid", "That episode isn't part of this title.");
      segmentId = e.segment_id;
    }
    if (a.unitId && !one(db, `SELECT 1 FROM reading_unit WHERE id = ? AND media_id = ?`, a.unitId, a.mediaId)) throw new RepoError("invalid", "That chapter isn't part of this title.");
    const t = validAt(a.at) ?? now();
    const uid = newUid();
    const r = db
      .prepare(`INSERT INTO moment (uid, media_id, segment_id, episode_id, unit_id, timestamp_sec, title, description, favorite, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
      .get(uid, a.mediaId, segmentId, a.episodeId ?? null, a.unitId ?? null, a.timestampSec ?? null, title, (a.description ?? "").slice(0, 4000), a.favorite ? 1 : 0, t, t) as { id: number };
    return { status: "applied", message: `Saved the moment “${title}”.`, result: { momentId: r.id, uid } };
  }, db);
}

/** A quick note, kept in your personal wiki (linked to the title when given). */
export function captureNote(a: { mediaId?: number; text: string; title?: string } & OpMeta, db: DB = getDb()): CaptureResult {
  return withReceipt("capture.note", a, { mediaId: a.mediaId ?? null, text: a.text, title: a.title ?? null }, (): CaptureResult => {
    const text = a.text.trim().slice(0, 20000);
    if (!text) throw new RepoError("invalid", "Write something first.");
    const m = a.mediaId ? mediaRef(db, a.mediaId) : null;
    const t = validAt(a.at) ?? now();
    const title = (a.title?.trim() || (m ? `Note on ${m.title}` : text.split("\n")[0])).slice(0, 200);
    const uid = newUid();
    const slug = `note-${uid.slice(0, 8)}`;
    const r = db
      .prepare(`INSERT INTO wiki_note (uid, slug, title, body, kind, verification, subject, subject_id, created_at, updated_at) VALUES (?,?,?,?,'note','personal',?,?,?,?) RETURNING id`)
      .get(uid, slug, title, text, m ? "media" : null, m?.id ?? null, t, t) as { id: number };
    if (m) db.prepare(`INSERT OR IGNORE INTO wiki_link (note_id, subject, subject_id) VALUES (?, 'media', ?)`).run(r.id, m.id);
    return { status: "applied", message: "Note saved to your wiki.", result: { noteId: r.id, slug } };
  }, db);
}

// ---- what the sheet offers -----------------------------------------------------------------

export interface CaptureTarget {
  mediaId: number;
  type: MediaType;
  title: string;
  href: string;
  posterUrl: string | null;
  /** The one-tap action for it and its label ("S2 E5", "Chapter 41", "Stop timer"). */
  next: { action: "capture.nextEpisode" | "capture.nextUnit" | "capture.session"; label: string; args: Record<string, unknown> } | null;
  rating: number | null;
}

/** Titles in progress with their next step, plus running timers. Small and bounded (≤12). */
export function captureContext(db: DB = getDb()): { today: string; targets: CaptureTarget[]; timers: { sessionId: number; mediaId: number; title: string; startedAt: string | null }[] } {
  const h = homeData(db);
  const targets: CaptureTarget[] = [];
  const ratings = new Map<number, number | null>();
  const seen = new Set<number>();
  const cards = [...h.continueWatching, ...h.continuePlaying, ...h.continueReading].sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? "")).slice(0, 12);
  if (cards.length) for (const r of all<{ media_id: number; rating: number | null }>(db, `SELECT media_id, rating FROM review WHERE media_id IN (${cards.map(() => "?").join(",")})`, ...cards.map((c) => c.id))) ratings.set(r.media_id, r.rating);
  for (const c of cards) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    let next: CaptureTarget["next"] = null;
    if ((c.type === "tv" || c.type === "anime") && c.next) next = { action: "capture.nextEpisode", label: c.next.code, args: { mediaId: c.id, episodeId: c.next.episodeId } };
    else if (c.type === "book" || c.type === "manga" || c.type === "comic") {
      const u = nextUnit(c.id, db);
      if (u) next = { action: "capture.nextUnit", label: `${u.kind[0].toUpperCase()}${u.kind.slice(1)} ${u.number}`, args: { mediaId: c.id, unitId: u.id } };
    } else if (c.type === "game") next = { action: "capture.session", label: "Start session", args: { mediaId: c.id, op: "start" } };
    targets.push({ mediaId: c.id, type: c.type, title: c.title, href: c.href, posterUrl: c.posterUrl, next, rating: ratings.get(c.id) ?? null });
  }
  const timers = runningTimers(db).map((t) => ({ sessionId: t.id, mediaId: t.mediaId, title: t.title, startedAt: t.startedAt }));
  return { today: today(db), targets, timers };
}

/** Minimal title facts for the sheet after picking a title from search. */
export function captureTitle(mediaId: number, db: DB = getDb()) {
  const m = mediaRef(db, mediaId);
  const r = one<{ rating: number | null; status: string | null; watched_on: string | null }>(db, `SELECT rating, status, watched_on FROM review WHERE media_id = ?`, mediaId);
  let next: CaptureTarget["next"] = null;
  if (m.type === "tv" || m.type === "anime") {
    const d = getMediaDetail(mediaId, db)!;
    const p = activePointer(d.segments);
    const seg = p.nextEpisode ? d.segments.find((s) => s.id === p.nextEpisode!.segmentId) : null;
    if (p.nextEpisode && seg) next = { action: "capture.nextEpisode", label: episodeCode(seg, p.nextEpisode), args: { mediaId, episodeId: p.nextEpisode.id } };
  } else if (m.type === "book" || m.type === "manga" || m.type === "comic") {
    const u = nextUnit(mediaId, db);
    if (u) next = { action: "capture.nextUnit", label: `${u.kind[0].toUpperCase()}${u.kind.slice(1)} ${u.number}`, args: { mediaId, unitId: u.id } };
  }
  return { mediaId, type: m.type, title: m.title, href: mediaHref(m), rating: r?.rating ?? null, status: r?.status ?? null, watchedBefore: !!r?.watched_on, next };
}
