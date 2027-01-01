import { getDb } from "../../db";
import { withReviewHistory } from "../../s5/history/hooks";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, checkFresh, day, mediaRef, newUid, now, one, requireKind, touchMedia, type Row } from "./util";
import { deleteUndoable } from "./exactDelete";

/**
 * Runs: playthroughs (games) and read-throughs (books, manga, comics). A title can have many;
 * starting a replay or reread adds a run and never overwrites an earlier one.
 *
 * Progress is stored as recorded, in its own unit: a page in a given edition, minutes of an
 * audiobook, or a percentage you set. Playtime is NEVER turned into a percentage and a page
 * count is never turned into reading time: those are separate facts.
 */
export const RUN_OUTCOMES = ["active", "paused", "finished", "main_story", "full", "abandoned"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];
export const POSITION_UNITS = ["page", "minute", "chapter", "percent", "location"] as const;
export type PositionUnit = (typeof POSITION_UNITS)[number];

export interface Run {
  id: number;
  uid: string;
  mediaId: number;
  editionId: number | null;
  editionLabel: string | null;
  editionPages: number | null;
  editionMinutes: number | null;
  number: number;
  label: string | null;
  startedOn: string | null;
  finishedOn: string | null;
  outcome: RunOutcome;
  /** Completion you set (games: how far through; never derived from playtime). */
  percent: number | null;
  position: number | null;
  positionUnit: PositionUnit | null;
  /** Percent through the edition when the position and its length are both known; null otherwise. */
  positionPercent: number | null;
  /** Recorded session minutes on this run (actual time only). */
  minutes: number;
  note: string;
  updatedAt: string;
}

const RUN_SQL = `SELECT r.*, e.label AS edition_label, e.page_count AS edition_pages, e.duration_min AS edition_minutes,
  (SELECT COALESCE(SUM(s.duration_min), 0) FROM activity_session s WHERE s.run_id = r.id) AS minutes
  FROM run r LEFT JOIN edition e ON e.id = r.edition_id`;

function mapRun(r: Row, fallbackPages: number | null): Run {
  const c = camel(r) as unknown as Run & { createdAt?: string };
  const length = c.positionUnit === "page" ? (c.editionPages ?? fallbackPages) : c.positionUnit === "minute" ? c.editionMinutes : c.positionUnit === "percent" ? 100 : null;
  const positionPercent = c.position != null && length ? Math.min(100, Math.round((c.position / length) * 1000) / 10) : null;
  delete c.createdAt;
  return { ...c, minutes: Number(r.minutes ?? 0), positionPercent };
}
const pagesOf = (mediaId: number, db = getDb()) => (one<{ p: number | null }>(db, `SELECT page_count p FROM media_detail WHERE media_id = ?`, mediaId)?.p ?? null);

export const runsFor = (mediaId: number, db = getDb()): Run[] => {
  const pages = pagesOf(mediaId, db);
  return all(db, `${RUN_SQL} WHERE r.media_id = ? ORDER BY r.number`, mediaId).map((r) => mapRun(r, pages));
};
export function getRun(id: number, db = getDb()): Run {
  const r = one(db, `${RUN_SQL} WHERE r.id = ?`, id);
  if (!r) throw new RepoError("not_found", "That playthrough no longer exists.");
  return mapRun(r, pagesOf(Number(r.media_id), db));
}
/** The run you're on now: the newest active or paused one. */
export const currentRun = (mediaId: number, db = getDb()): Run | null => runsFor(mediaId, db).filter((r) => r.outcome === "active" || r.outcome === "paused").at(-1) ?? null;

const RUN_KINDS = ["game", "book", "manga", "comic"] as const;

export interface RunInput {
  editionId?: number | null;
  label?: string | null;
  startedOn?: string | null;
  finishedOn?: string | null;
  outcome?: RunOutcome;
  percent?: number | null;
  position?: number | null;
  positionUnit?: PositionUnit | null;
  note?: string;
}

/** Start a new run (a replay/reread when one exists already). The title's status becomes "in progress". */
export function startRun(mediaId: number, input: RunInput = {}, db = getDb()): Run {
  const m = mediaRef(db, mediaId);
  requireKind(m, RUN_KINDS, "Playthroughs and read-throughs");
  const id = db.transaction(() => {
    const n = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(number), 0) n FROM run WHERE media_id = ?`, mediaId)!.n) + 1;
    const unit = input.positionUnit ?? (m.type === "book" ? "page" : m.type === "game" ? null : "chapter");
    const r = db
      .prepare(`INSERT INTO run (uid, media_id, edition_id, number, label, started_on, finished_on, outcome, percent, position, position_unit, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
      .get(newUid(), mediaId, input.editionId ?? null, n, input.label ?? null, day(input.startedOn) ?? now().slice(0, 10), day(input.finishedOn), input.outcome ?? "active", input.percent ?? null, input.position ?? null, unit, input.note ?? "", now(), now()) as { id: number };
    withReviewHistory(db, mediaId, () => db.prepare(`INSERT INTO review (media_id, status, created_at, updated_at) VALUES (?, 'watching', ?, ?) ON CONFLICT(media_id) DO UPDATE SET status = CASE WHEN review.status IS NULL OR review.status IN ('plan', 'on_hold', 'completed', 'dropped') THEN 'watching' ELSE review.status END, last_watched_at = excluded.updated_at, updated_at = excluded.updated_at`).run(mediaId, now(), now()), "started a run");
    touchMedia(db, mediaId);
    audit(db, "start_run", "media", mediaId, { number: n });
    return r.id;
  })();
  return getRun(id, db);
}

const COLS: Record<keyof RunInput, string> = { editionId: "edition_id", label: "label", startedOn: "started_on", finishedOn: "finished_on", outcome: "outcome", percent: "percent", position: "position", positionUnit: "position_unit", note: "note" };

/**
 * Change a run. Returns the run before and after, so the caller can undo exactly.
 * Finishing a run (finished/main story/100%/abandoned) also sets the title's status, and a game's
 * completion level, unless you've picked those yourself since.
 */
export function updateRun(id: number, patch: RunInput, expectedUpdatedAt?: string, db = getDb()): { before: Run; after: Run } {
  const cur = one(db, `SELECT * FROM run WHERE id = ?`, id);
  checkFresh(cur, expectedUpdatedAt, "playthrough");
  const before = getRun(id, db);
  if (patch.percent != null && (patch.percent < 0 || patch.percent > 100)) throw new RepoError("invalid", "Completion goes from 0 to 100%.");
  if (patch.position != null && patch.position < 0) throw new RepoError("invalid", "Position can't be negative.");
  db.transaction(() => {
    const ent = Object.entries(patch).filter(([k, v]) => k in COLS && v !== undefined) as [keyof RunInput, unknown][];
    if (patch.outcome && patch.outcome !== "active" && patch.outcome !== "paused" && patch.finishedOn === undefined && !cur!.finished_on) ent.push(["finishedOn", now().slice(0, 10)]);
    if (ent.length)
      db.prepare(`UPDATE run SET ${ent.map(([k]) => `${COLS[k]} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...ent.map(([k, v]) => (k === "startedOn" || k === "finishedOn" ? day(v as string) : v)), now(), id);
    const mediaId = Number(cur!.media_id);
    if (patch.outcome && patch.outcome !== before.outcome) {
      const status = patch.outcome === "abandoned" ? "dropped" : patch.outcome === "paused" ? "on_hold" : patch.outcome === "active" ? "watching" : "completed";
      withReviewHistory(db, mediaId, () => db.prepare(`UPDATE review SET status = ?, updated_at = ? WHERE media_id = ?`).run(status, now(), mediaId), `run ${patch.outcome.replace("_", " ")}`);
      if (patch.outcome === "main_story" || patch.outcome === "full") {
        db.prepare(`INSERT OR IGNORE INTO media_detail (media_id, updated_at) VALUES (?, ?)`).run(mediaId, now());
        // Never downgrade: 100% stays 100% even if a later playthrough only finishes the story.
        db.prepare(`UPDATE media_detail SET completion_level = CASE WHEN completion_level = 'full' THEN 'full' ELSE ? END, updated_at = ? WHERE media_id = ?`).run(patch.outcome, now(), mediaId);
      }
    }
    db.prepare(`UPDATE review SET last_watched_at = ? WHERE media_id = ?`).run(now(), mediaId);
    touchMedia(db, mediaId);
    audit(db, "update_run", "run", id, patch);
  })();
  return { before, after: getRun(id, db) };
}

/** Put a run back exactly as it was (undo). Refused if it changed again since. */
export function restoreRun(before: Run, expectedUpdatedAt: string, db = getDb()): Run {
  const cur = one(db, `SELECT * FROM run WHERE id = ?`, before.id);
  checkFresh(cur, expectedUpdatedAt, "playthrough");
  db.prepare(`UPDATE run SET edition_id = ?, label = ?, started_on = ?, finished_on = ?, outcome = ?, percent = ?, position = ?, position_unit = ?, note = ?, updated_at = ? WHERE id = ?`).run(
    before.editionId, before.label, before.startedOn, before.finishedOn, before.outcome, before.percent, before.position, before.positionUnit, before.note, before.updatedAt, before.id,
  );
  audit(db, "restore_run", "run", before.id, null);
  return getRun(before.id, db);
}

/** Delete a run. Its sessions stay (time you really spent), just no longer attached to it. */
export function deleteRun(id: number, db = getDb()) {
  const cur = one(db, `SELECT media_id, number FROM run WHERE id = ?`, id);
  if (!cur) return;
  const r = deleteUndoable(db, "run", { id }, "playthrough");
  audit(db, "delete_run", "media", Number(cur.media_id), { number: cur.number });
  return r;
}
