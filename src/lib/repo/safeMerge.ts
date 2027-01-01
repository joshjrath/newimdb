import { getDb, nowIso, type DB } from "../db";
import { audit } from "./audit";
import { fillEmptyMetadata, getMedia, metadataOf } from "./media";
import { peopleFor, setMediaPeople } from "./people";
import { setMediaTags, tagsFor } from "./tags";

/**
 * Non-destructive merge of one library entry into another, shared by duplicate merging and
 * anime franchise grouping. Every personal record on the removed entry is moved across:
 * reviews, seasons and episodes (merged episode by episode), episode ratings and flags,
 * watch history, lists, rankings, tier lists, ranking boards, release ranks, arcs, aliases,
 * tags, genres, companions, import records and the release watchlist.
 *
 * When both entries hold different values for the same thing (two different ratings for one
 * episode, two ranking positions), the kept entry's value stays and the other one is written
 * to `merge_log.conflicts`, where Studio → Data health shows it and lets you switch to it.
 * A full JSON snapshot of the removed entry is stored in `merge_log.snapshot` before
 * anything is deleted, so no value is ever silently discarded.
 */

type Row = Record<string, unknown>;

export interface MergeConflict {
  kind: "review" | "episode" | "ranking" | "tier" | "board" | "release_rank" | "anticipation" | "franchise_rating";
  field: string;
  /** Where it is: e.g. "season:1::" + episode number, a ranking kind, a board name. */
  where?: string;
  kept: unknown;
  other: unknown;
}

export interface MergeReport {
  keptId: number;
  removedId: number;
  removedTitle: string;
  moved: Record<string, number>;
  conflicts: MergeConflict[];
  logId: number | null;
}

export type MergeKind = "duplicate" | "franchise";

const all = (db: DB, sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as Row[];
const one = (db: DB, sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as Row | undefined;

/** Everything personal about one entry, as plain JSON (for merge_log and previews). */
export function snapshotEntry(db: DB, id: number): Row {
  const segments = all(db, `SELECT * FROM segment WHERE media_id = ? ORDER BY position`, id).map((s) => ({
    ...s,
    episodes: all(db, `SELECT e.*, a.state, a.rating, a.filler, a.favorite, a.solo, a.watched_at, a.updated_at AS assessed_at
                       FROM episode e LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE e.segment_id = ? ORDER BY e.number`, s.id),
  }));
  return {
    media: one(db, `SELECT * FROM media WHERE id = ?`, id),
    review: one(db, `SELECT * FROM review WHERE media_id = ?`, id) ?? null,
    segments,
    tags: all(db, `SELECT t.name FROM media_tag x JOIN tag t ON t.id = x.tag_id WHERE x.media_id = ?`, id).map((r) => r.name),
    genres: all(db, `SELECT g.name, x.state FROM media_genre x JOIN genre g ON g.id = x.genre_id WHERE x.media_id = ?`, id),
    people: all(db, `SELECT p.name FROM media_person x JOIN person p ON p.id = x.person_id WHERE x.media_id = ?`, id).map((r) => r.name),
    lists: all(db, `SELECT l.name, i.position, i.added_at FROM list_item i JOIN list l ON l.id = i.list_id WHERE i.media_id = ?`, id),
    rankings: all(db, `SELECT kind, position FROM ranking_item WHERE media_id = ?`, id),
    tier: one(db, `SELECT tier, position FROM tier_item WHERE media_id = ?`, id) ?? null,
    boards: all(db, `SELECT b.name, t.position, NULL AS tier FROM board_top t JOIN ranking_board b ON b.id = t.board_id WHERE t.media_id = ?
                     UNION ALL SELECT b.name, t.position, t.tier FROM board_tier t JOIN ranking_board b ON b.id = t.board_id WHERE t.media_id = ?`, id, id),
    releaseRanks: all(db, `SELECT year, position FROM release_rank WHERE media_id = ?`, id),
    arcs: all(db, `SELECT name, first_ep, last_ep, created_at FROM arc WHERE media_id = ?`, id),
    aliases: all(db, `SELECT imdb_id, tmdb_id, title, year, created_at FROM media_alias WHERE media_id = ?`, id),
    watchLog: all(db, `SELECT watched_on, rating, note, watched_in, source_ref, created_at FROM watch_log WHERE media_id = ?`, id),
    anticipation: one(db, `SELECT * FROM anticipation WHERE media_id = ?`, id) ?? null,
    imports: all(db, `SELECT source, external_id, decision, imported_at FROM import_record WHERE media_id = ?`, id),
  };
}

const segKey = (s: Row) =>
  s.kind === "season" || s.kind === "cour" ? `${s.kind}:${s.season_number ?? ""}:${s.cour_number ?? ""}` : `${s.kind}:${String(s.label ?? "").trim().toLowerCase()}`;

interface Assessment {
  state: string;
  rating: number | null;
  filler: number;
  favorite: number;
  solo: number;
  watched_at: string | null;
}
const blank = (a: Assessment) => a.state === "unwatched" && a.rating == null && !a.filler && !a.favorite && !a.solo && !a.watched_at;
const same = (a: Assessment, b: Assessment) =>
  a.state === b.state && a.rating === b.rating && !!a.filler === !!b.filler && !!a.favorite === !!b.favorite && a.solo === b.solo && a.watched_at === b.watched_at;

/** Merge the episodes of `otherSeg` into `keepSeg` (same season), episode by episode. */
function mergeSegment(db: DB, keepSeg: number, otherSeg: number, where: string, moved: Record<string, number>, conflicts: MergeConflict[]) {
  const theirs = all(db, `SELECT * FROM episode WHERE segment_id = ?`, otherSeg);
  const getA = (epId: unknown) => one(db, `SELECT state, rating, filler, favorite, solo, watched_at FROM episode_assessment WHERE episode_id = ?`, epId) as Assessment | undefined;
  for (const e of theirs) {
    const k = one(db, `SELECT * FROM episode WHERE segment_id = ? AND number = ?`, keepSeg, e.number);
    if (!k) {
      db.prepare(`UPDATE episode SET segment_id = ? WHERE id = ?`).run(keepSeg, e.id);
      moved.episodes = (moved.episodes ?? 0) + 1;
      continue;
    }
    db.prepare(`UPDATE episode SET title = COALESCE(title, ?), air_date = COALESCE(air_date, ?), overview = COALESCE(overview, ?), provider_ref = COALESCE(provider_ref, ?) WHERE id = ?`).run(
      e.title, e.air_date, e.overview, e.provider_ref, k.id,
    );
    const oa = getA(e.id);
    if (!oa || blank(oa)) continue;
    const ka = getA(k.id);
    if (!ka || blank(ka)) {
      db.prepare(`DELETE FROM episode_assessment WHERE episode_id = ?`).run(k.id);
      db.prepare(`UPDATE episode_assessment SET episode_id = ? WHERE episode_id = ?`).run(k.id, e.id);
      moved.episodeAssessments = (moved.episodeAssessments ?? 0) + 1;
      continue;
    }
    if (same(ka, oa)) continue;
    // Both have something. Flags are positive marks: keep the union. Watched beats unwatched.
    const next: Assessment = { ...ka, filler: ka.filler || oa.filler ? 1 : 0, favorite: ka.favorite || oa.favorite ? 1 : 0 };
    if (ka.state !== "watched" && oa.state === "watched") Object.assign(next, { state: "watched", rating: oa.rating, watched_at: oa.watched_at ?? ka.watched_at });
    else {
      if (ka.state === "watched" && oa.state === "watched" && ka.rating !== oa.rating) {
        if (ka.rating == null) next.rating = oa.rating;
        else if (oa.rating != null) conflicts.push({ kind: "episode", field: "rating", where: `${where}#${e.number}`, kept: ka.rating, other: oa.rating });
      }
      if (!next.watched_at && oa.watched_at) next.watched_at = oa.watched_at;
      else if (ka.watched_at && oa.watched_at && ka.watched_at !== oa.watched_at) conflicts.push({ kind: "episode", field: "watched_at", where: `${where}#${e.number}`, kept: ka.watched_at, other: oa.watched_at });
      if (ka.state === "unwatched" && oa.state === "skipped") next.state = "skipped";
    }
    if (!ka.solo && oa.solo) next.solo = oa.solo;
    else if (ka.solo && oa.solo && ka.solo !== oa.solo) conflicts.push({ kind: "episode", field: "solo", where: `${where}#${e.number}`, kept: ka.solo, other: oa.solo });
    db.prepare(`UPDATE episode_assessment SET state = ?, rating = ?, filler = ?, favorite = ?, solo = ?, watched_at = ?, updated_at = ? WHERE episode_id = ?`).run(
      next.state, next.state === "watched" ? next.rating : null, next.filler, next.favorite, next.solo, next.watched_at, nowIso(), k.id,
    );
    moved.episodeAssessmentsCombined = (moved.episodeAssessmentsCombined ?? 0) + 1;
  }
  db.prepare(`UPDATE media_alias SET segment_id = ? WHERE segment_id = ?`).run(keepSeg, otherSeg);
}

/** Move seasons/episodes across: matched seasons merge, the rest move over after the kept ones. */
function moveSegments(db: DB, keepId: number, removeId: number, moved: Record<string, number>, conflicts: MergeConflict[]) {
  const mine = all(db, `SELECT * FROM segment WHERE media_id = ? ORDER BY position`, keepId);
  const theirs = all(db, `SELECT * FROM segment WHERE media_id = ? ORDER BY position`, removeId);
  if (!theirs.length) return;
  const byKey = new Map(mine.map((s) => [segKey(s), s]));
  let pos = mine.length ? Math.max(...mine.map((s) => Number(s.position))) + 1 : 0;
  for (const s of theirs) {
    const match = byKey.get(segKey(s));
    if (match) mergeSegment(db, Number(match.id), Number(s.id), segKey(s), moved, conflicts);
    else {
      db.prepare(`UPDATE segment SET media_id = ?, position = ?, updated_at = ? WHERE id = ?`).run(keepId, mine.length ? pos++ : s.position, nowIso(), s.id);
      moved.segments = (moved.segments ?? 0) + 1;
    }
  }
}

function mergeReview(db: DB, keepId: number, removeId: number, kind: MergeKind, removedTitle: string, moved: Record<string, number>, conflicts: MergeConflict[]) {
  const o = one(db, `SELECT * FROM review WHERE media_id = ?`, removeId);
  if (!o) return;
  const k = one(db, `SELECT * FROM review WHERE media_id = ?`, keepId);
  if (!k) {
    db.prepare(`UPDATE review SET media_id = ? WHERE media_id = ?`).run(keepId, removeId);
    moved.review = 1;
    return;
  }
  if (kind === "franchise") {
    // The folded film's own review text goes onto the series, prefixed with its title.
    const body = String(o.body ?? "").trim();
    if (body) db.prepare(`UPDATE review SET body = CASE WHEN body = '' THEN ? ELSE body || char(10) || char(10) || ? END WHERE media_id = ?`).run(`${removedTitle}: ${body}`, `${removedTitle}: ${body}`, keepId);
    return;
  }
  const fields = ["rating", "rating_label", "body", "watched_on", "status", "watched_in"] as const;
  const empty = (v: unknown) => v == null || v === "";
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const f of fields) {
    if (empty(o[f])) continue;
    if (empty(k[f])) {
      sets.push(`${f} = ?`);
      vals.push(o[f]);
    } else if (k[f] !== o[f]) conflicts.push({ kind: "review", field: f, kept: k[f], other: o[f] });
  }
  if (o.last_watched_at && (!k.last_watched_at || String(o.last_watched_at) > String(k.last_watched_at))) {
    sets.push(`last_watched_at = ?`);
    vals.push(o.last_watched_at);
  }
  if (sets.length) db.prepare(`UPDATE review SET ${sets.join(", ")}, updated_at = ? WHERE media_id = ?`).run(...vals, nowIso(), keepId);
}

/** Tables keyed by (something, media_id): move rows the kept entry doesn't have; record clashes. */
function moveKeyed(
  db: DB,
  keepId: number,
  removeId: number,
  table: string,
  keyCols: string[],
  compare: string[],
  conflictKind: MergeConflict["kind"],
  label: (r: Row) => string,
  moved: Record<string, number>,
  conflicts: MergeConflict[],
) {
  const where = keyCols.map((c) => `${c} = ?`).join(" AND ");
  for (const r of all(db, `SELECT * FROM ${table} WHERE media_id = ?`, removeId)) {
    const keys = keyCols.map((c) => r[c]);
    const mine = one(db, `SELECT * FROM ${table} WHERE media_id = ?${where ? ` AND ${where}` : ""}`, keepId, ...keys);
    if (!mine) {
      db.prepare(`UPDATE ${table} SET media_id = ? WHERE media_id = ?${where ? ` AND ${where}` : ""}`).run(keepId, removeId, ...keys);
      moved[table] = (moved[table] ?? 0) + 1;
    } else if (compare.some((c) => mine[c] !== r[c])) {
      conflicts.push({ kind: conflictKind, field: compare.join("+"), where: label(r), kept: Object.fromEntries(compare.map((c) => [c, mine[c]])), other: Object.fromEntries(compare.map((c) => [c, r[c]])) });
    }
  }
}

/**
 * Merge `removeId` into `keepId`. Runs inside the caller's transaction (or its own).
 * `segmentsMoved`: franchise folding places the seasons itself first.
 */
export function mergeEntries(db: DB, keepId: number, removeId: number, kind: MergeKind, opts: { segmentsMoved?: boolean; keepMetadata?: boolean; ratingPlaced?: boolean } = {}): MergeReport {
  return db.transaction(() => {
    const keep = one(db, `SELECT id, uid, title FROM media WHERE id = ?`, keepId);
    const rem = one(db, `SELECT id, uid, title, year, imdb_id, tmdb_id FROM media WHERE id = ?`, removeId);
    if (!keep || !rem || keepId === removeId) throw new Error("Both titles must exist and be different.");
    const snapshot = snapshotEntry(db, removeId);
    const moved: Record<string, number> = {};
    const conflicts: MergeConflict[] = [];

    const other = opts.keepMetadata ? null : getMedia(removeId, db);
    if (other) fillEmptyMetadata(keepId, metadataOf(other), db);
    mergeReview(db, keepId, removeId, kind, String(rem.title), moved, conflicts);
    if (kind === "franchise" && snapshot.review && (snapshot.review as Row).rating != null && !opts.ratingPlaced) {
      // A folded entry's overall rating has no place on the series: keep it on record.
      conflicts.push({ kind: "franchise_rating", field: "rating", where: String(rem.title), kept: null, other: (snapshot.review as Row).rating });
    }
    if (!opts.segmentsMoved) moveSegments(db, keepId, removeId, moved, conflicts);

    setMediaTags(db, keepId, [...tagsFor(db, keepId), ...tagsFor(db, removeId)]);
    setMediaPeople(db, keepId, [...new Set([...peopleFor(db, keepId), ...peopleFor(db, removeId)].map((p) => p.id))]);
    moved.genres = db.prepare(`INSERT OR IGNORE INTO media_genre (media_id, genre_id, state) SELECT ?, genre_id, state FROM media_genre WHERE media_id = ?`).run(keepId, removeId).changes;

    moveKeyed(db, keepId, removeId, "list_item", ["list_id"], [], "ranking", () => "", moved, conflicts); // membership only; kept position wins
    moveKeyed(db, keepId, removeId, "ranking_item", ["kind"], ["position"], "ranking", (r) => String(r.kind), moved, conflicts);
    moveKeyed(db, keepId, removeId, "tier_item", [], ["tier", "position"], "tier", () => "tier list", moved, conflicts);
    moveKeyed(db, keepId, removeId, "board_top", ["board_id"], ["position"], "board", (r) => `board ${r.board_id}`, moved, conflicts);
    moveKeyed(db, keepId, removeId, "board_tier", ["board_id"], ["tier", "position"], "board", (r) => `board ${r.board_id}`, moved, conflicts);
    moveKeyed(db, keepId, removeId, "release_rank", ["year"], ["position"], "release_rank", (r) => String(r.year), moved, conflicts);
    moveKeyed(db, keepId, removeId, "anticipation", [], ["release_date", "planned_in", "priority", "note"], "anticipation", () => "watchlist", moved, conflicts);

    // Arcs: identical ones (same name and range) are already there; every other arc moves.
    for (const a of all(db, `SELECT * FROM arc WHERE media_id = ?`, removeId)) {
      const dup = one(db, `SELECT 1 FROM arc WHERE media_id = ? AND name = ? COLLATE NOCASE AND first_ep = ? AND last_ep = ?`, keepId, a.name, a.first_ep, a.last_ep);
      if (!dup) {
        db.prepare(`UPDATE arc SET media_id = ? WHERE id = ?`).run(keepId, a.id);
        moved.arcs = (moved.arcs ?? 0) + 1;
      }
    }
    moved.aliases = db.prepare(`UPDATE media_alias SET media_id = ? WHERE media_id = ?`).run(keepId, removeId).changes;
    // Remember the removed title so later imports of it land on the kept entry (franchise
    // folding records its own alias, pointing at the season it became).
    if (kind === "duplicate")
      db.prepare(`INSERT INTO media_alias (media_id, segment_id, imdb_id, tmdb_id, title, year, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?)`).run(keepId, rem.imdb_id, rem.tmdb_id, rem.title, rem.year, nowIso());
    moved.importRecords = db.prepare(`UPDATE import_record SET media_id = ? WHERE media_id = ?`).run(keepId, removeId).changes;
    moved.watchLog = db.prepare(`UPDATE watch_log SET media_id = ? WHERE media_id = ?`).run(keepId, removeId).changes;
    db.prepare(`INSERT OR IGNORE INTO media_external_id (media_id, provider, external_id, created_at) SELECT ?, provider, external_id, created_at FROM media_external_id WHERE media_id = ?`).run(keepId, removeId);

    const logId = Number(
      (db
        .prepare(`INSERT INTO merge_log (at, kind, kept_media_id, kept_uid, kept_title, removed_uid, removed_title, snapshot, conflicts, resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id`)
        .get(nowIso(), kind, keepId, keep.uid, keep.title, rem.uid, rem.title, JSON.stringify(snapshot), JSON.stringify(conflicts), conflicts.length ? null : nowIso()) as { id: number }).id,
    );
    db.prepare(`DELETE FROM media WHERE id = ?`).run(removeId);
    db.prepare(`UPDATE media SET version = version + 1, updated_at = ? WHERE id = ?`).run(nowIso(), keepId);
    audit(db, kind === "franchise" ? "group_franchise" : "merge_entry", "media", keepId, { removed: rem.title, uid: rem.uid, conflicts: conflicts.length, logId });
    return { keptId: keepId, removedId: removeId, removedTitle: String(rem.title), moved, conflicts, logId };
  })();
}

class Rollback extends Error {
  constructor(public report: MergeReport) {
    super("preview");
  }
}

/** What a merge would do, without changing anything: runs it and rolls it back. */
export function previewMerge(keepId: number, removeId: number, db = getDb()): MergeReport {
  try {
    db.transaction(() => {
      throw new Rollback({ ...mergeEntries(db, keepId, removeId, "duplicate"), logId: null });
    })();
  } catch (e) {
    if (e instanceof Rollback) return e.report;
    throw e;
  }
  throw new Error("unreachable");
}

// ---- reviewing what was kept -------------------------------------------------------

export interface MergeLogEntry {
  id: number;
  at: string;
  kind: MergeKind;
  keptMediaId: number | null;
  keptTitle: string;
  removedTitle: string;
  conflicts: MergeConflict[];
  resolvedAt: string | null;
}

export function listMergeLog(db = getDb(), opts: { unresolvedOnly?: boolean } = {}): MergeLogEntry[] {
  return (all(db, `SELECT id, at, kind, kept_media_id, kept_title, removed_title, conflicts, resolved_at FROM merge_log ${opts.unresolvedOnly ? "WHERE resolved_at IS NULL" : ""} ORDER BY id DESC LIMIT 200`)).map((r) => ({
    id: Number(r.id),
    at: String(r.at),
    kind: r.kind as MergeKind,
    keptMediaId: r.kept_media_id == null ? null : Number(r.kept_media_id),
    keptTitle: String(r.kept_title),
    removedTitle: String(r.removed_title),
    conflicts: JSON.parse(String(r.conflicts)) as MergeConflict[],
    resolvedAt: (r.resolved_at as string | null) ?? null,
  }));
}

const REVIEW_FIELDS = new Set(["rating", "rating_label", "body", "watched_on", "status", "watched_in"]);

/**
 * Switch one recorded conflict to the other value (review fields and episode ratings/dates),
 * or just mark the entry reviewed. The value that is replaced is recorded in its place, so
 * switching twice brings the original back.
 */
export function resolveConflict(logId: number, index: number | null, action: "use_other" | "keep", db = getDb()) {
  db.transaction(() => {
    const r = one(db, `SELECT * FROM merge_log WHERE id = ?`, logId);
    if (!r) throw new Error("Not found.");
    const list = JSON.parse(String(r.conflicts)) as (MergeConflict & { resolved?: string })[];
    const targets = index == null ? list.map((_, i) => i) : [index];
    for (const i of targets) {
      const c = list[i];
      if (!c) continue;
      if (action === "use_other" && r.kept_media_id != null) {
        const mediaId = Number(r.kept_media_id);
        if (c.kind === "review" && REVIEW_FIELDS.has(c.field)) {
          db.prepare(`UPDATE review SET ${c.field} = ?, updated_at = ? WHERE media_id = ?`).run(c.other as never, nowIso(), mediaId);
          [c.kept, c.other] = [c.other, c.kept];
        } else if (c.kind === "episode" && (c.field === "rating" || c.field === "watched_at") && c.where) {
          const [seg, num] = c.where.split("#");
          const ep = all(db, `SELECT e.id, s.kind, s.season_number, s.cour_number, s.label FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND e.number = ?`, mediaId, Number(num)).find(
            (x) => segKey(x) === seg,
          );
          if (ep) {
            db.prepare(`UPDATE episode_assessment SET ${c.field} = ?, updated_at = ? WHERE episode_id = ?`).run(c.other as never, nowIso(), ep.id);
            [c.kept, c.other] = [c.other, c.kept];
          }
        }
      }
      c.resolved = nowIso();
    }
    const done = list.every((c) => c.resolved);
    db.prepare(`UPDATE merge_log SET conflicts = ?, resolved_at = ? WHERE id = ?`).run(JSON.stringify(list), done ? nowIso() : null, logId);
    if (r.kept_media_id != null) db.prepare(`UPDATE media SET version = version + 1 WHERE id = ?`).run(r.kept_media_id);
  })();
}
