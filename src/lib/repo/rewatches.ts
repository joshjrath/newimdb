import { deleteUndoable } from "./eco/exactDelete";
import { withReviewHistory } from "../s5/history/hooks";
import { recordHistory } from "../s5/history/record";
import { getDb, nowIso, type DB } from "../db";
import { RepoError } from "../errors";
import { isValidRating } from "../domain/rating";
import { audit } from "./audit";
import { touchWatched } from "./media";

/**
 * Rewatches: extra watches of a title you already have. The title stays one entry (one card,
 * counted once); each rewatch is a dated log line with its own optional rating and note.
 */

export interface Rewatch {
  id: number;
  mediaId: number;
  watchedOn: string;
  rating: number | null;
  note: string;
  watchedIn: "theater" | "streaming" | null;
  /** 2 for the second watch, 3 for the third… */
  ordinal: number;
}

export interface RewatchInput {
  watchedOn: string;
  rating?: number | null;
  note?: string;
  watchedIn?: "theater" | "streaming" | null;
  /** Make this rewatch's rating your rating for the title too. */
  updateRating?: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
type Row = { id: number; media_id: number; watched_on: string; rating: number | null; note: string; watched_in: Rewatch["watchedIn"] };
const map = (r: Row, ordinal: number): Rewatch => ({ id: r.id, mediaId: r.media_id, watchedOn: r.watched_on, rating: r.rating, note: r.note, watchedIn: r.watched_in, ordinal });

function check(input: RewatchInput) {
  if (!DATE.test(input.watchedOn) || Number.isNaN(Date.parse(input.watchedOn))) throw new RepoError("invalid", "Pick the date you rewatched it.");
  if (input.rating != null && !isValidRating(input.rating)) throw new RepoError("invalid", "Ratings go from ½ to 5 stars.");
}

/** A title's rewatches, oldest first, numbered from 2 (the first watch is the title itself). */
export function listRewatches(mediaId: number, db = getDb()): Rewatch[] {
  const rows = db.prepare(`SELECT * FROM watch_log WHERE media_id = ? ORDER BY watched_on, id`).all(mediaId) as Row[];
  return rows.map((r, i) => map(r, i + 2));
}

export function addRewatch(mediaId: number, input: RewatchInput, db = getDb(), sourceRef: string | null = null): number | null {
  check(input);
  if (!db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(mediaId)) throw new RepoError("not_found", "That title no longer exists.");
  let id: number | null = null;
  db.transaction(() => {
    const row = db
      .prepare(`INSERT OR IGNORE INTO watch_log (media_id, watched_on, rating, note, watched_in, source_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .get(mediaId, input.watchedOn, input.rating ?? null, (input.note ?? "").trim().slice(0, 4000), input.watchedIn ?? null, sourceRef, nowIso()) as { id: number } | undefined;
    id = row?.id ?? null;
    if (id == null) return; // already logged (e.g. the same Letterboxd diary entry imported twice)
    touchWatched(db, mediaId, input.watchedOn);
    if (input.updateRating && input.rating != null) withReviewHistory(db, mediaId, () => db.prepare(`UPDATE review SET rating = ?, updated_at = ? WHERE media_id = ?`).run(input.rating, nowIso(), mediaId), "after a rewatch");
    recordHistory({ kind: "rewatch_logged", subject: "media", subjectId: mediaId, mediaId, after: { watchedOn: input.watchedOn, rating: input.rating ?? null }, occurredAt: /^\d{4}-\d{2}-\d{2}$/.test(input.watchedOn) ? `${input.watchedOn}T12:00:00.000Z` : undefined, source: sourceRef ? "import" : "recorded" }, db);
    db.prepare(`UPDATE media SET version = version + 1 WHERE id = ?`).run(mediaId);
    audit(db, "log_rewatch", "media", mediaId, { on: input.watchedOn });
  })();
  return id;
}

export function updateRewatch(id: number, input: RewatchInput, db = getDb()) {
  check(input);
  const cur = db.prepare(`SELECT media_id FROM watch_log WHERE id = ?`).get(id) as { media_id: number } | undefined;
  if (!cur) throw new RepoError("not_found", "That rewatch is gone.");
  db.prepare(`UPDATE watch_log SET watched_on = ?, rating = ?, note = ?, watched_in = ? WHERE id = ?`).run(input.watchedOn, input.rating ?? null, (input.note ?? "").trim().slice(0, 4000), input.watchedIn ?? null, id);
  touchWatched(db, cur.media_id, input.watchedOn);
  if (input.updateRating && input.rating != null) withReviewHistory(db, cur.media_id, () => db.prepare(`UPDATE review SET rating = ?, updated_at = ? WHERE media_id = ?`).run(input.rating, nowIso(), cur.media_id), "after a rewatch");
  return cur.media_id;
}

export function deleteRewatch(id: number, db = getDb()) {
  const cur = db.prepare(`SELECT media_id FROM watch_log WHERE id = ?`).get(id) as { media_id: number } | undefined;
  if (!cur) throw new RepoError("not_found", "That rewatch is gone.");
  const r = deleteUndoable(db, "watch_log", { id }, "rewatch");
  audit(db, "delete_rewatch", "media", cur.media_id);
  return { mediaId: cur.media_id, undoToken: r.undoToken };
}

/** How many times each of these titles was rewatched. */
export function rewatchCounts(db: DB, ids: number[]): Map<number, number> {
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT media_id, COUNT(*) n FROM watch_log WHERE media_id IN (${ids.map(() => "?").join(",")}) GROUP BY media_id`).all(...ids) as { media_id: number; n: number }[];
  return new Map(rows.map((r) => [r.media_id, r.n]));
}

export interface RewatchDiaryEntry extends Rewatch {
  title: string;
  year: number | null;
  type: "movie" | "tv" | "anime";
  posterUrl: string | null;
  /** Your rating for the title (the latest), next to this watch's. */
  titleRating: number | null;
}

/** Every rewatch, newest first (the Rewatches view), plus the most rewatched titles. */
export function rewatchDiary(type: "movie" | "tv" | "anime" = "movie", db = getDb()) {
  const rows = db
    .prepare(
      `SELECT w.*, m.title, m.year, m.type, m.poster_url AS posterUrl, r.rating AS titleRating,
              (SELECT COUNT(*) FROM watch_log w2 WHERE w2.media_id = w.media_id AND (w2.watched_on < w.watched_on OR (w2.watched_on = w.watched_on AND w2.id < w.id))) + 2 AS ordinal
       FROM watch_log w JOIN media m ON m.id = w.media_id LEFT JOIN review r ON r.media_id = m.id
       WHERE m.type = ? ORDER BY w.watched_on DESC, w.id DESC`,
    )
    .all(type) as (Row & { title: string; year: number | null; type: RewatchDiaryEntry["type"]; posterUrl: string | null; titleRating: number | null; ordinal: number })[];
  const entries: RewatchDiaryEntry[] = rows.map((r) => ({ ...map(r, r.ordinal), title: r.title, year: r.year, type: r.type, posterUrl: r.posterUrl, titleRating: r.titleRating }));
  const byTitle = new Map<number, { mediaId: number; title: string; year: number | null; type: RewatchDiaryEntry["type"]; posterUrl: string | null; watches: number; last: string }>();
  for (const e of entries) {
    const t = byTitle.get(e.mediaId) ?? { mediaId: e.mediaId, title: e.title, year: e.year, type: e.type, posterUrl: e.posterUrl, watches: 1, last: e.watchedOn };
    t.watches++;
    if (e.watchedOn > t.last) t.last = e.watchedOn;
    byTitle.set(e.mediaId, t);
  }
  const most = [...byTitle.values()].sort((a, b) => b.watches - a.watches || b.last.localeCompare(a.last)).slice(0, 10);
  return { entries, most, titles: byTitle.size };
}

export function countRewatches(type: "movie" | "tv" | "anime" = "movie", db = getDb()): number {
  return (db.prepare(`SELECT COUNT(*) n FROM watch_log w JOIN media m ON m.id = w.media_id WHERE m.type = ?`).get(type) as { n: number }).n;
}

/* backups: by title uid */
export function exportRewatches(db = getDb()) {
  return db.prepare(`SELECT m.uid, w.watched_on AS watchedOn, w.rating, w.note, w.watched_in AS watchedIn, w.source_ref AS sourceRef, w.created_at AS createdAt FROM watch_log w JOIN media m ON m.id = w.media_id ORDER BY w.id`).all() as {
    uid: string;
    watchedOn: string;
    rating: number | null;
    note: string;
    watchedIn: Rewatch["watchedIn"];
    sourceRef: string | null;
    createdAt?: string;
  }[];
}

export function restoreRewatches(rows: ReturnType<typeof exportRewatches>, db = getDb()) {
  const idOf = db.prepare(`SELECT id FROM media WHERE uid = ?`);
  const ins = db.prepare(`INSERT OR IGNORE INTO watch_log (media_id, watched_on, rating, note, watched_in, source_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  // Skip a rewatch that's already there (restoring twice, or carried over from the library).
  const has = db.prepare(`SELECT 1 FROM watch_log WHERE media_id = ? AND watched_on = ? AND rating IS ? AND note = ? AND watched_in IS ?`);
  for (const r of rows) {
    const m = idOf.get(r.uid) as { id: number } | undefined;
    if (m && !has.get(m.id, r.watchedOn, r.rating, r.note, r.watchedIn)) ins.run(m.id, r.watchedOn, r.rating, r.note, r.watchedIn, r.sourceRef, r.createdAt ?? nowIso());
  }
}
