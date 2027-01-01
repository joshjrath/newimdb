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
  kind:
    | "review" | "episode" | "ranking" | "tier" | "board" | "release_rank" | "anticipation" | "franchise_rating"
    | "detail" | "criterion" | "unit" | "character_role" | "franchise_member" | "queue" | "space_item" | "shared_rating" | "relation";
  field: string;
  /** Where it is: e.g. "season:1::" + episode number, a ranking kind, a board name. */
  where?: string;
  kept: unknown;
  other: unknown;
  /** For keyed records: the table and key columns, so the other value can be switched in. */
  table?: string;
  keys?: Record<string, unknown>;
  /** Set once you've chosen. */
  resolved?: string;
}

/**
 * Format families. Titles in different families are related works (a book and its film,
 * a manga and its anime), never duplicates: they are linked, not merged.
 */
export const FORMAT_FAMILY: Record<string, string> = { movie: "screen", tv: "screen", anime: "screen", game: "game", book: "book", manga: "manga", comic: "comic" };
export const sameFormatFamily = (a: string, b: string) => (FORMAT_FAMILY[a] ?? a) === (FORMAT_FAMILY[b] ?? b);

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
    externalIds: all(db, `SELECT provider, external_id FROM media_external_id WHERE media_id = ?`, id),
    ...(hasTable(db, "run")
      ? {
          detail: one(db, `SELECT * FROM media_detail WHERE media_id = ?`, id) ?? null,
          creators: all(db, `SELECT name, role, position FROM media_creator WHERE media_id = ?`, id),
          editions: all(db, `SELECT * FROM edition WHERE media_id = ?`, id),
          access: all(db, `SELECT * FROM media_access WHERE media_id = ?`, id),
          runs: all(db, `SELECT * FROM run WHERE media_id = ?`, id),
          sessions: all(db, `SELECT * FROM activity_session WHERE media_id = ?`, id),
          milestones: all(db, `SELECT * FROM milestone WHERE media_id = ?`, id),
          readingUnits: all(db, `SELECT u.*, k.state, k.rating, k.favorite, k.read_at FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = ?`, id),
          criterionScores: all(db, `SELECT criterion, score, note FROM criterion_score WHERE media_id = ?`, id),
          characters: all(db, `SELECT c.uid, c.name, r.role, r.first_appearance FROM character_role r JOIN character c ON c.id = r.character_id WHERE r.media_id = ?`, id),
          franchises: all(db, `SELECT f.uid, f.name, m.order_position, m.source FROM franchise_member m JOIN franchise f ON f.id = m.franchise_id WHERE m.media_id = ?`, id),
          relations: all(db, `SELECT * FROM media_relation WHERE from_media_id = ? OR to_media_id = ?`, id, id),
          queue: all(db, `SELECT * FROM queue_item WHERE media_id = ?`, id),
          plans: all(db, `SELECT * FROM plan_event WHERE media_id = ?`, id),
          releaseEvents: all(db, `SELECT * FROM release_event WHERE media_id = ?`, id),
          spaceItems: all(db, `SELECT * FROM space_item WHERE media_id = ?`, id),
          sharedRatings: all(db, `SELECT * FROM shared_rating WHERE media_id = ?`, id),
        }
      : {}),
  };
}

const hasTable = (db: DB, name: string) => Boolean(one(db, `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, name));
const bump = (moved: Record<string, number>, k: string, n = 1) => {
  if (n) moved[k] = (moved[k] ?? 0) + n;
};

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
    if (hasTable(db, "shared_episode")) {
      // Shared progress and rankings of the removed copy's episode follow it to the kept one.
      bump(moved, "sharedEpisodes", db.prepare(`INSERT OR IGNORE INTO shared_episode (space_id, episode_id, marked_at) SELECT space_id, ?, marked_at FROM shared_episode WHERE episode_id = ?`).run(k.id, e.id).changes);
      db.prepare(`UPDATE OR IGNORE board_entry SET entity_id = ? WHERE entity = 'episode' AND entity_id = ?`).run(k.id, e.id);
    }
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
  if (hasTable(db, "board_entry")) db.prepare(`UPDATE OR IGNORE board_entry SET entity_id = ? WHERE entity = 'segment' AND entity_id = ?`).run(keepSeg, otherSeg);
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
  const where = keyCols.map((c) => `${c} IS ?`).join(" AND ");
  for (const r of all(db, `SELECT * FROM ${table} WHERE media_id = ?`, removeId)) {
    const keys = keyCols.map((c) => r[c]);
    const mine = one(db, `SELECT * FROM ${table} WHERE media_id = ?${where ? ` AND ${where}` : ""}`, keepId, ...keys);
    if (!mine) {
      db.prepare(`UPDATE ${table} SET media_id = ? WHERE media_id = ?${where ? ` AND ${where}` : ""}`).run(keepId, removeId, ...keys);
      moved[table] = (moved[table] ?? 0) + 1;
    } else if (compare.some((c) => mine[c] !== r[c])) {
      conflicts.push({
        kind: conflictKind,
        field: compare.join("+"),
        where: label(r),
        kept: Object.fromEntries(compare.map((c) => [c, mine[c]])),
        other: Object.fromEntries(compare.map((c) => [c, r[c]])),
        table,
        keys: Object.fromEntries(keyCols.map((c) => [c, r[c]])),
      });
    }
  }
}


/** Sprint 02 records: details, editions, playthroughs, sessions, reading progress, ratings, plans… */
function moveEcosystem(db: DB, keepId: number, removeId: number, removedTitle: string, moved: Record<string, number>, conflicts: MergeConflict[]) {
  // Kind-specific details: fill what the kept title lacks; differing values are recorded.
  const od = one(db, `SELECT * FROM media_detail WHERE media_id = ?`, removeId);
  if (od) {
    const kd = one(db, `SELECT * FROM media_detail WHERE media_id = ?`, keepId);
    if (!kd) bump(moved, "detail", db.prepare(`UPDATE media_detail SET media_id = ? WHERE media_id = ?`).run(keepId, removeId).changes);
    else {
      const sets: string[] = [], vals: unknown[] = [];
      for (const [f, v] of Object.entries(od)) {
        if (f === "media_id" || f === "updated_at" || v == null || v === "") continue;
        if (kd[f] == null || kd[f] === "") (sets.push(`${f} = ?`), vals.push(v));
        else if (kd[f] !== v) conflicts.push({ kind: "detail", field: f, kept: kd[f], other: v, table: "media_detail", keys: {} });
      }
      if (sets.length) db.prepare(`UPDATE media_detail SET ${sets.join(", ")}, updated_at = ? WHERE media_id = ?`).run(...vals, nowIso(), keepId);
    }
  }
  bump(moved, "creators", db.prepare(`INSERT OR IGNORE INTO media_creator (media_id, name, role, position) SELECT ?, name, role, position FROM media_creator WHERE media_id = ?`).run(keepId, removeId).changes);
  for (const t of ["edition", "media_access", "activity_session", "milestone", "release_event"])
    bump(moved, t, db.prepare(`UPDATE ${t} SET media_id = ? WHERE media_id = ?`).run(keepId, removeId).changes);
  bump(moved, "plan_event", db.prepare(`UPDATE plan_event SET media_id = ? WHERE media_id = ?`).run(keepId, removeId).changes);
  // Playthroughs/read-throughs: appended after the kept ones; the old number stays in the label.
  let next = Number(one(db, `SELECT COALESCE(MAX(number), 0) n FROM run WHERE media_id = ?`, keepId)!.n);
  for (const r of all(db, `SELECT id, number, label FROM run WHERE media_id = ? ORDER BY number`, removeId)) {
    db.prepare(`UPDATE run SET media_id = ?, number = ?, label = COALESCE(label, ?) WHERE id = ?`).run(keepId, ++next, `#${r.number} from “${removedTitle}”`, r.id);
    bump(moved, "runs");
  }
  // Volumes/chapters/issues: matching ones merge mark by mark, the rest move.
  const unitKey = (u: Row) => `${u.kind}|${u.continuity ?? ""}|${u.number}`;
  const mine = new Map(all(db, `SELECT * FROM reading_unit WHERE media_id = ?`, keepId).map((u) => [unitKey(u), u]));
  const remap = new Map<number, number>();
  for (const u of all(db, `SELECT * FROM reading_unit WHERE media_id = ? ORDER BY sort_key`, removeId)) {
    const k = mine.get(unitKey(u));
    if (!k) {
      db.prepare(`UPDATE reading_unit SET media_id = ? WHERE id = ?`).run(keepId, u.id);
      bump(moved, "readingUnits");
      continue;
    }
    remap.set(Number(u.id), Number(k.id));
    db.prepare(`UPDATE reading_unit SET title = COALESCE(title, ?), released_on = COALESCE(released_on, ?), cover_url = COALESCE(cover_url, ?), pages = COALESCE(pages, ?) WHERE id = ?`).run(u.title, u.released_on, u.cover_url, u.pages, k.id);
    const om = one(db, `SELECT * FROM reading_mark WHERE unit_id = ?`, u.id);
    if (om && !(om.state === "unread" && om.rating == null && !om.favorite && !om.read_at)) {
      const km = one(db, `SELECT * FROM reading_mark WHERE unit_id = ?`, k.id);
      if (!km || (km.state === "unread" && km.rating == null && !km.favorite && !km.read_at)) {
        db.prepare(`DELETE FROM reading_mark WHERE unit_id = ?`).run(k.id);
        db.prepare(`UPDATE reading_mark SET unit_id = ? WHERE unit_id = ?`).run(k.id, u.id);
        bump(moved, "readingMarks");
      } else {
        const where = unitKey(u);
        const state = km.state === "read" || om.state === "read" ? "read" : km.state === "skipped" || om.state === "skipped" ? "skipped" : "unread";
        let rating = km.rating ?? null;
        if (km.rating == null) rating = om.rating ?? null;
        else if (om.rating != null && om.rating !== km.rating) conflicts.push({ kind: "unit", field: "rating", where, kept: km.rating, other: om.rating });
        let readAt = km.read_at ?? om.read_at ?? null;
        if (km.read_at && om.read_at && km.read_at !== om.read_at) conflicts.push({ kind: "unit", field: "read_at", where, kept: km.read_at, other: om.read_at });
        if (state !== "read") (rating = null, readAt = km.read_at ?? null);
        db.prepare(`UPDATE reading_mark SET state = ?, rating = ?, favorite = ?, read_at = ?, updated_at = ? WHERE unit_id = ?`).run(state, rating, km.favorite || om.favorite ? 1 : 0, readAt, nowIso(), k.id);
        bump(moved, "readingMarksCombined");
      }
    }
    db.prepare(`INSERT OR IGNORE INTO shared_unit (space_id, unit_id, marked_at) SELECT space_id, ?, marked_at FROM shared_unit WHERE unit_id = ?`).run(k.id, u.id);
    db.prepare(`UPDATE OR IGNORE board_entry SET entity_id = ? WHERE entity = 'unit' AND entity_id = ?`).run(k.id, u.id);
  }
  for (const [from, to] of remap) {
    db.prepare(`UPDATE reading_unit SET parent_id = ? WHERE parent_id = ?`).run(to, from);
    db.prepare(`INSERT OR IGNORE INTO collected_issue (collected_id, issue_id, position) SELECT ?, issue_id, position FROM collected_issue WHERE collected_id = ?`).run(to, from);
    db.prepare(`INSERT OR IGNORE INTO collected_issue (collected_id, issue_id, position) SELECT collected_id, ?, position FROM collected_issue WHERE issue_id = ?`).run(to, from);
  }
  moveKeyed(db, keepId, removeId, "criterion_score", ["criterion"], ["score"], "criterion", (r) => String(r.criterion), moved, conflicts);
  moveKeyed(db, keepId, removeId, "character_role", ["character_id"], ["role"], "character_role", (r) => `character ${r.character_id}`, moved, conflicts);
  moveKeyed(db, keepId, removeId, "franchise_member", ["franchise_id"], ["order_position"], "franchise_member", (r) => `franchise ${r.franchise_id}`, moved, conflicts);
  moveKeyed(db, keepId, removeId, "queue_item", ["space_id"], ["lane"], "queue", (r) => (r.space_id == null ? "your queue" : `shared queue ${r.space_id}`), moved, conflicts);
  moveKeyed(db, keepId, removeId, "space_item", ["space_id"], ["list"], "space_item", (r) => `space ${r.space_id}`, moved, conflicts);
  moveKeyed(db, keepId, removeId, "shared_rating", ["space_id", "rater"], ["rating"], "shared_rating", (r) => `space ${r.space_id} · ${r.rater}`, moved, conflicts);
  // Relationships: re-pointed; one that would now link the title to itself is dropped (it's in the snapshot).
  for (const r of all(db, `SELECT * FROM media_relation WHERE from_media_id = ? OR to_media_id = ?`, removeId, removeId)) {
    const from = r.from_media_id === removeId ? keepId : Number(r.from_media_id);
    const to = r.to_media_id === removeId ? keepId : Number(r.to_media_id);
    if (from === to) {
      db.prepare(`DELETE FROM media_relation WHERE id = ?`).run(r.id);
      continue;
    }
    const clash = one(db, `SELECT * FROM media_relation WHERE from_media_id = ? AND to_media_id = ? AND relation = ? AND source = ? AND id <> ?`, from, to, r.relation, r.source, r.id);
    if (clash) {
      if (clash.note !== r.note || clash.hidden !== r.hidden) conflicts.push({ kind: "relation", field: "note+hidden", where: `${r.relation}`, kept: { note: clash.note, hidden: clash.hidden }, other: { note: r.note, hidden: r.hidden } });
      db.prepare(`DELETE FROM media_relation WHERE id = ?`).run(r.id);
    } else db.prepare(`UPDATE media_relation SET from_media_id = ?, to_media_id = ? WHERE id = ?`).run(from, to, r.id);
    bump(moved, "relations");
  }
  db.prepare(`DELETE FROM availability WHERE media_id = ?`).run(removeId); // a cache; refetched
}

/**
 * Merge `removeId` into `keepId`. Runs inside the caller's transaction (or its own).
 * `segmentsMoved`: franchise folding places the seasons itself first.
 */
export function mergeEntries(db: DB, keepId: number, removeId: number, kind: MergeKind, opts: { segmentsMoved?: boolean; keepMetadata?: boolean; ratingPlaced?: boolean } = {}): MergeReport {
  return db.transaction(() => {
    const keep = one(db, `SELECT id, uid, title, type FROM media WHERE id = ?`, keepId);
    const rem = one(db, `SELECT id, uid, title, type, year, imdb_id, tmdb_id FROM media WHERE id = ?`, removeId);
    if (!keep || !rem || keepId === removeId) throw new Error("Both titles must exist and be different.");
    if (!sameFormatFamily(String(keep.type), String(rem.type)))
      throw new Error(`“${rem.title}” (${rem.type}) and “${keep.title}” (${keep.type}) are different formats: link them as related works instead of merging.`);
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
    if (hasTable(db, "run")) moveEcosystem(db, keepId, removeId, String(rem.title), moved, conflicts);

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
  conflicts: (MergeConflict & { switchable: boolean })[];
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
    conflicts: (JSON.parse(String(r.conflicts)) as MergeConflict[]).map((c) => ({ ...c, switchable: conflictSwitchable(c) })),
    resolvedAt: (r.resolved_at as string | null) ?? null,
  }));
}

const REVIEW_FIELDS = new Set(["rating", "rating_label", "body", "watched_on", "status", "watched_in"]);
const EPISODE_FIELDS = new Set(["rating", "watched_at", "solo"]);
const DETAIL_FIELDS = new Set(["subtitle", "series_name", "series_position", "publication_status", "total_chapters", "total_volumes", "page_count", "multiplayer", "coop", "completion_level", "completion_label", "order_note"]);

/** Ordered lists: which table, which rows share an order, and the position column. */
const ORDERED: Record<string, { scope: string[] }> = {
  ranking_item: { scope: ["kind"] },
  tier_item: { scope: ["tier"] },
  board_top: { scope: ["board_id"] },
  board_tier: { scope: ["board_id", "tier"] },
  release_rank: { scope: ["year"] },
};

/** Put `mediaId` at the place `position` had in its ordered list, renumbering the others. */
function placeAt(db: DB, table: string, scopeVals: Record<string, unknown>, mediaId: number, position: number) {
  const scope = ORDERED[table].scope;
  const where = scope.map((c) => `${c} IS ?`).join(" AND ");
  const vals = scope.map((c) => scopeVals[c]);
  const rows = all(db, `SELECT media_id, position FROM ${table} WHERE ${where} ORDER BY position, media_id`, ...vals).filter((r) => Number(r.media_id) !== mediaId);
  const index = rows.filter((r) => Number(r.position) < position).length;
  rows.splice(index, 0, { media_id: mediaId });
  const base = Math.min(position, ...rows.filter((r) => r.position != null).map((r) => Number(r.position)));
  rows.forEach((r, i) => db.prepare(`UPDATE ${table} SET position = ? WHERE ${where} AND media_id = ?`).run(Number.isFinite(base) ? base + i : i, ...vals, r.media_id));
}

/** Legacy conflicts (recorded before tables/keys were stored) mapped to their table. */
function keyedTarget(c: MergeConflict): { table: string; keys: Record<string, unknown> } | null {
  if (c.table) return { table: c.table, keys: c.keys ?? {} };
  const board = /^board (\d+)$/.exec(c.where ?? "")?.[1];
  switch (c.kind) {
    case "ranking": return c.where ? { table: "ranking_item", keys: { kind: c.where } } : null;
    case "tier": return { table: "tier_item", keys: {} };
    case "board": return board ? { table: c.field.includes("tier") ? "board_tier" : "board_top", keys: { board_id: Number(board) } } : null;
    case "release_rank": return c.where ? { table: "release_rank", keys: { year: Number(c.where) } } : null;
    case "anticipation": return { table: "anticipation", keys: {} };
    default: return null;
  }
}

/** Whether "use the other value" can actually be applied for this conflict. */
export function conflictSwitchable(c: MergeConflict): boolean {
  if (c.kind === "review") return REVIEW_FIELDS.has(c.field);
  if (c.kind === "episode") return EPISODE_FIELDS.has(c.field) && Boolean(c.where);
  if (c.kind === "unit") return (c.field === "rating" || c.field === "read_at") && Boolean(c.where);
  if (c.kind === "detail") return DETAIL_FIELDS.has(c.field);
  if (c.kind === "franchise_rating" || c.kind === "relation") return false;
  return keyedTarget(c) != null;
}

/** Apply the other value of one conflict. Throws if it can't (nothing is marked resolved then). */
function applyOther(db: DB, mediaId: number, c: MergeConflict) {
  const now = nowIso();
  if (c.kind === "review" && REVIEW_FIELDS.has(c.field)) {
    db.prepare(`UPDATE review SET ${c.field} = ?, updated_at = ? WHERE media_id = ?`).run(c.other as never, now, mediaId);
  } else if (c.kind === "episode" && EPISODE_FIELDS.has(c.field) && c.where) {
    const [seg, num] = c.where.split("#");
    const ep = all(db, `SELECT e.id, s.kind, s.season_number, s.cour_number, s.label FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND e.number = ?`, mediaId, Number(num)).find((x) => segKey(x) === seg);
    if (!ep) throw new Error("That episode no longer exists, so the other value can't be applied.");
    if (c.field === "rating") {
      const a = one(db, `SELECT state FROM episode_assessment WHERE episode_id = ?`, ep.id);
      if (a?.state !== "watched") throw new Error("That episode is no longer marked watched, so it can't take a rating.");
    }
    db.prepare(`UPDATE episode_assessment SET ${c.field} = ?, updated_at = ? WHERE episode_id = ?`).run(c.other as never, now, ep.id);
  } else if (c.kind === "unit" && c.where) {
    const [kind, continuity, number] = c.where.split("|");
    const u = one(db, `SELECT u.id, k.state FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = ? AND u.kind = ? AND COALESCE(u.continuity, '') = ? AND u.number = ?`, mediaId, kind, continuity, number);
    if (!u || u.state !== "read") throw new Error("That chapter or issue is no longer marked read, so the other value can't be applied.");
    db.prepare(`UPDATE reading_mark SET ${c.field === "rating" ? "rating" : "read_at"} = ?, updated_at = ? WHERE unit_id = ?`).run(c.other as never, now, u.id);
  } else if (c.kind === "detail" && DETAIL_FIELDS.has(c.field)) {
    db.prepare(`UPDATE media_detail SET ${c.field} = ?, updated_at = ? WHERE media_id = ?`).run(c.other as never, now, mediaId);
  } else {
    const t = keyedTarget(c);
    if (!t || !c.other || typeof c.other !== "object") throw new Error("This kind of difference can only be acknowledged.");
    const other = c.other as Record<string, unknown>;
    const keyCols = Object.keys(t.keys);
    const where = ["media_id = ?", ...keyCols.map((k) => `${k} IS ?`)].join(" AND ");
    const exists = one(db, `SELECT * FROM ${t.table} WHERE ${where}`, mediaId, ...keyCols.map((k) => t.keys[k]));
    if (!exists) throw new Error("The kept entry no longer has that record, so the other value can't be applied.");
    const cols = Object.keys(other).filter((k) => /^[a-z_]+$/.test(k) && k in exists);
    if (!cols.length) throw new Error("Nothing to apply.");
    if (ORDERED[t.table] && "position" in other) {
      const nonPos = cols.filter((k) => k !== "position");
      if (nonPos.length) db.prepare(`UPDATE ${t.table} SET ${nonPos.map((k) => `${k} = ?`).join(", ")} WHERE ${where}`).run(...nonPos.map((k) => other[k]), mediaId, ...keyCols.map((k) => t.keys[k]));
      const row = one(db, `SELECT * FROM ${t.table} WHERE media_id = ?${keyCols.map((k) => ` AND ${k} IS ?`).join("")}`, mediaId, ...keyCols.map((k) => t.keys[k]))!;
      placeAt(db, t.table, row, mediaId, Number(other.position));
    } else {
      db.prepare(`UPDATE ${t.table} SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE ${where}`).run(...cols.map((k) => other[k]), mediaId, ...keyCols.map((k) => t.keys[k]));
    }
  }
}

/**
 * Resolve recorded conflicts. "keep": you've looked and the kept value stays (the other one
 * remains on record in the merge log). "use_other": the other value is written, and the value
 * it replaced is recorded in its place, so switching twice brings the original back. A switch
 * that can't actually be applied throws and leaves the conflict unresolved: nothing is ever
 * marked resolved without its value having changed or being kept on record.
 */
export function resolveConflict(logId: number, index: number | null, action: "use_other" | "keep", db = getDb()) {
  db.transaction(() => {
    const r = one(db, `SELECT * FROM merge_log WHERE id = ?`, logId);
    if (!r) throw new Error("Not found.");
    const list = JSON.parse(String(r.conflicts)) as MergeConflict[];
    const targets = index == null ? list.map((_, i) => i) : [index];
    if (index != null && !list[index]) throw new Error("No such difference.");
    if (action === "use_other" && r.kept_media_id == null) throw new Error("The kept title was deleted since; only acknowledging is possible.");
    for (const i of targets) {
      const c = list[i];
      if (action === "use_other") {
        if (!conflictSwitchable(c)) {
          if (index != null) throw new Error("This kind of difference can only be acknowledged.");
          continue; // "use all others": leave these for you to acknowledge
        }
        applyOther(db, Number(r.kept_media_id), c);
        [c.kept, c.other] = [c.other, c.kept];
      }
      c.resolved = nowIso();
    }
    const done = list.every((c) => c.resolved);
    db.prepare(`UPDATE merge_log SET conflicts = ?, resolved_at = ? WHERE id = ?`).run(JSON.stringify(list), done ? nowIso() : null, logId);
    if (r.kept_media_id != null) db.prepare(`UPDATE media SET version = version + 1 WHERE id = ?`).run(r.kept_media_id);
    audit(db, "resolve_conflict", "merge_log", logId, { index, action });
  })();
}
