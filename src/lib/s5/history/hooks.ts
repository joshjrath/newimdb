import type { DB } from "../../db";
import { recordHistory } from "./record";

/**
 * Small, additive helpers the existing write paths call so the Time Machine learns about changes
 * from now on. They only ever APPEND to history_event (through recordHistory, which never throws)
 * and never alter the write they describe.
 */

export interface ReviewState {
  rating: number | null;
  status: string | null;
  body: string;
  featured: boolean;
}

/** The review's current rating/status/body, or nulls when there is no review yet. */
export function reviewState(db: DB, mediaId: number): ReviewState {
  try {
    const r = db.prepare(`SELECT rating, status, body, featured FROM review WHERE media_id = ?`).get(mediaId) as { rating: number | null; status: string | null; body: string | null; featured: number | null } | undefined;
    return { rating: r?.rating ?? null, status: r?.status ?? null, body: r?.body ?? "", featured: Number(r?.featured ?? 0) === 1 };
  } catch {
    return { rating: null, status: null, body: "", featured: false };
  }
}

/** Record what changed between two review states (rating, status, completion, review text). */
export function noteReviewChange(db: DB, mediaId: number, before: ReviewState, after: ReviewState, note = ""): void {
  if (before.rating !== after.rating) recordHistory({ kind: "rating_changed", subject: "media", subjectId: mediaId, mediaId, before: { rating: before.rating }, after: { rating: after.rating }, note }, db);
  if (before.status !== after.status) {
    recordHistory({ kind: "status_changed", subject: "media", subjectId: mediaId, mediaId, before: { status: before.status }, after: { status: after.status }, note }, db);
    if (after.status === "completed") recordHistory({ kind: "completed", subject: "media", subjectId: mediaId, mediaId, after: { status: "completed" }, note }, db);
    else if (after.status === "watching" && (before.status == null || before.status === "plan")) recordHistory({ kind: "started", subject: "media", subjectId: mediaId, mediaId, after: { status: "watching" }, note }, db);
  }
  if (before.featured !== after.featured) recordHistory({ kind: after.featured ? "favourite_added" : "favourite_removed", subject: "media", subjectId: mediaId, mediaId, note }, db);
  if ((before.body ?? "") !== (after.body ?? "") && (after.body ?? "").trim()) recordHistory({ kind: "review_edited", subject: "media", subjectId: mediaId, mediaId, note: note || (before.body ? "edited" : "written") }, db);
}

/** Wrap a review write: snapshot before, run it, record the difference. Returns the write's result. */
export function withReviewHistory<T>(db: DB, mediaId: number, write: () => T, note = ""): T {
  const before = reviewState(db, mediaId);
  const out = write();
  noteReviewChange(db, mediaId, before, reviewState(db, mediaId), note);
  return out;
}

export interface CharacterState {
  rating: number | null;
  favorite: boolean;
}
export function characterState(db: DB, id: number): CharacterState {
  try {
    const r = db.prepare(`SELECT rating, favorite FROM character WHERE id = ?`).get(id) as { rating: number | null; favorite: number } | undefined;
    return { rating: r?.rating ?? null, favorite: Number(r?.favorite ?? 0) === 1 };
  } catch {
    return { rating: null, favorite: false };
  }
}
export function noteCharacterChange(db: DB, id: number, before: CharacterState, after: CharacterState): void {
  if (before.rating !== after.rating) recordHistory({ kind: "character_rated", subject: "character", subjectId: id, before: { rating: before.rating }, after: { rating: after.rating } }, db);
  if (before.favorite !== after.favorite) recordHistory({ kind: after.favorite ? "favourite_added" : "favourite_removed", subject: "character", subjectId: id }, db);
}

/**
 * Rank changes on a board: compares positions before and after a save and records entries,
 * exits and moves within the top `topN` (so reordering 500 titles doesn't flood history).
 */
export function noteRankChanges(db: DB, board: string, before: Map<number, number>, after: Map<number, number>, topN = 25, subject: "media" | "character" = "media"): void {
  const ids = new Set([...before.keys(), ...after.keys()]);
  for (const id of ids) {
    const b = before.get(id) ?? null;
    const a = after.get(id) ?? null;
    if (b === a) continue;
    if ((b == null || b > topN) && (a == null || a > topN)) continue;
    recordHistory({ kind: "rank_changed", subject: "board", subjectId: id, mediaId: subject === "media" ? id : null, before: { position: b, board }, after: { position: a, board } }, db);
  }
}
