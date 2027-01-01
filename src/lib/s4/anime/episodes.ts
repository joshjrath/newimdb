import { getDb, type DB } from "../../db";
import { nextStamp } from "../stamp";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, day, halfStar, newUid, now, one } from "../../repo/eco/util";
import type { Certainty, Provenance } from "../contracts";
import { episodeRevealed, revealCtx } from "./reveal";

/**
 * Episode intelligence: a paged, filterable episode list for series of any length (a 1,100-episode
 * show is never sent to the browser whole), episode metadata with provenance, your episode
 * reviews and rewatches.
 *
 * Two kinds of data are kept strictly apart:
 *  - METADATA about the episode (canon/filler/recap classification, broadcast date) in
 *    `episode_meta`, with where it came from and how certain it is;
 *  - YOUR values (watched, your rating, favourite, your filler mark) in `episode_assessment`,
 *    plus your words in `episode_review` and rewatches in `episode_rewatch`.
 * Nothing here that writes metadata touches episode_assessment, and a provider's classification
 * never overwrites a correction you made (source = 'user').
 */
export type EpisodeCanon = "canon" | "filler" | "mixed" | "original" | "recap" | "special" | "unknown";
export const EPISODE_CANONS: EpisodeCanon[] = ["canon", "filler", "mixed", "original", "recap", "special", "unknown"];

export interface EpisodeRowView {
  id: number;
  segmentId: number;
  segmentLabel: string;
  segmentKind: string;
  number: number;
  /** Main-order position (null for specials/OVAs/movies). */
  position: number | null;
  /** Null when withheld by the Spoiler Shield (never sent). */
  title: string | null;
  overview: string | null;
  withheld: boolean;
  airDate: string | null;
  state: string;
  rating: number | null;
  favorite: boolean;
  /** Your own filler mark (personal). */
  myFiller: boolean;
  meta: { canon: EpisodeCanon; source: Provenance; sourceName: string | null; certainty: Certainty; broadcastOn: string | null } | null;
  hasReview: boolean;
  rewatches: number;
}
export interface EpisodeQuery {
  mediaId: number;
  page?: number;
  pageSize?: number;
  segmentId?: number;
  /** Filter by metadata classification. */
  canon?: EpisodeCanon | "not-filler";
  state?: "watched" | "unwatched" | "skipped";
  favorite?: boolean;
  /** Only episodes inside a story part. */
  partId?: number;
  /** Jump to a main-order position (the page containing it is returned). */
  around?: number;
}
export interface EpisodePage {
  items: EpisodeRowView[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  /** Main-order position you'd watch next (first unwatched after the frontier). */
  next: number | null;
}

const POS_CTE = `pos AS (SELECT e.id, ROW_NUMBER() OVER (ORDER BY s.position, s.id, e.number, e.id) AS p FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND s.kind IN ('season','cour'))`;

export function episodePage(q: EpisodeQuery, db: DB = getDb()): EpisodePage {
  const pageSize = Math.max(10, Math.min(100, q.pageSize ?? 50));
  const where: string[] = ["s.media_id = ?"];
  const args: unknown[] = [q.mediaId, q.mediaId];
  if (q.segmentId) (where.push("s.id = ?"), args.push(q.segmentId));
  if (q.canon === "not-filler") where.push(`COALESCE(em.canon, 'unknown') NOT IN ('filler','recap') AND COALESCE(a.filler, 0) = 0`);
  else if (q.canon) (where.push("COALESCE(em.canon, 'unknown') = ?"), args.push(q.canon));
  if (q.state === "watched") where.push("a.state = 'watched'");
  else if (q.state === "skipped") where.push("a.state = 'skipped'");
  else if (q.state === "unwatched") where.push("COALESCE(a.state, 'unwatched') = 'unwatched'");
  if (q.favorite) where.push("a.favorite = 1");
  if (q.partId) {
    where.push(`EXISTS (SELECT 1 FROM story_part_range r JOIN pos f ON f.id = r.from_episode_id JOIN pos t ON t.id = r.to_episode_id WHERE r.part_id = ? AND pos.p BETWEEN MIN(f.p, t.p) AND MAX(f.p, t.p))`);
    args.push(q.partId);
  }
  const from = `FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN pos ON pos.id = e.id LEFT JOIN episode_assessment a ON a.episode_id = e.id LEFT JOIN episode_meta em ON em.episode_id = e.id WHERE ${where.join(" AND ")}`;
  const order = `ORDER BY CASE WHEN s.kind IN ('season','cour') THEN 0 ELSE 1 END, s.position, s.id, e.number, e.id`;
  const total = Number((db.prepare(`WITH ${POS_CTE} SELECT COUNT(*) AS n ${from}`).get(...args) as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  let page = Math.max(1, Math.min(pages, q.page ?? 1));
  if (q.around != null && !q.page) {
    const idx = Number((db.prepare(`WITH ${POS_CTE} SELECT COUNT(*) AS n ${from} AND (pos.p IS NOT NULL AND pos.p < ?)`).get(...args, q.around) as { n: number }).n);
    page = Math.min(pages, Math.floor(idx / pageSize) + 1);
  }
  const rows = db
    .prepare(
      `WITH ${POS_CTE} SELECT e.id, e.segment_id, s.label AS seg_label, s.kind AS seg_kind, e.number, pos.p AS position, e.title, e.overview, e.air_date,
              COALESCE(a.state, 'unwatched') AS state, a.rating, COALESCE(a.favorite, 0) AS favorite, COALESCE(a.filler, 0) AS my_filler,
              em.canon, em.source AS meta_source, em.source_name, em.certainty, em.broadcast_on,
              EXISTS (SELECT 1 FROM episode_review r WHERE r.episode_id = e.id AND (r.body <> '' OR r.note <> '')) AS has_review,
              (SELECT COUNT(*) FROM episode_rewatch w WHERE w.episode_id = e.id) AS rewatches
       ${from} ${order} LIMIT ? OFFSET ?`,
    )
    .all(...args, pageSize, (page - 1) * pageSize) as Record<string, unknown>[];
  const ctx = revealCtx(q.mediaId, db);
  const items = rows.map((r): EpisodeRowView => {
    const shown = episodeRevealed(ctx, Number(r.id), r.state === "watched");
    return {
      id: Number(r.id), segmentId: Number(r.segment_id), segmentLabel: String(r.seg_label), segmentKind: String(r.seg_kind), number: Number(r.number), position: (r.position as number) ?? null,
      title: shown ? ((r.title as string) ?? null) : null, overview: shown ? ((r.overview as string) ?? null) : null, withheld: !shown && Boolean(r.title || r.overview),
      airDate: (r.air_date as string) ?? null, state: String(r.state), rating: (r.rating as number) ?? null, favorite: Boolean(r.favorite), myFiller: Boolean(r.my_filler),
      meta: r.canon ? { canon: r.canon as EpisodeCanon, source: r.meta_source as Provenance, sourceName: (r.source_name as string) ?? null, certainty: r.certainty as Certainty, broadcastOn: (r.broadcast_on as string) ?? null } : null,
      hasReview: Boolean(r.has_review), rewatches: Number(r.rewatches),
    };
  });
  const f = ctx.progress?.frontier ?? 0;
  const next = ctx.pos.size > f ? f + 1 : null;
  return { items, total, page, pageSize, pages, next };
}

/**
 * Record an episode's classification. A provider/import value never replaces one you set
 * (returns `kept: true`); your correction always wins and is marked source 'user'.
 * Never reads or writes episode_assessment (your watched state, rating and filler mark).
 */
export function setEpisodeMeta(
  episodeId: number,
  input: { canon?: EpisodeCanon; certainty?: Certainty; broadcastOn?: string | null; source?: Provenance; sourceName?: string | null },
  db: DB = getDb(),
): { kept: boolean } {
  if (!one(db, `SELECT 1 FROM episode WHERE id = ?`, episodeId)) throw new RepoError("not_found", "That episode no longer exists.");
  const source = input.source ?? "user";
  const cur = one<{ source: string }>(db, `SELECT source FROM episode_meta WHERE episode_id = ?`, episodeId);
  if (cur && cur.source === "user" && source !== "user") return { kept: true };
  const broadcast = input.broadcastOn === undefined ? undefined : day(input.broadcastOn, "broadcast date");
  db.prepare(
    `INSERT INTO episode_meta (episode_id, canon, source, source_name, certainty, broadcast_on, updated_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(episode_id) DO UPDATE SET canon = COALESCE(?, canon), source = excluded.source, source_name = excluded.source_name, certainty = COALESCE(?, certainty),
       broadcast_on = CASE WHEN ? THEN excluded.broadcast_on ELSE broadcast_on END, updated_at = excluded.updated_at`,
  ).run(
    episodeId, input.canon ?? "unknown", source, input.sourceName ?? (source === "user" ? null : (input.sourceName ?? null)), input.certainty ?? (source === "user" ? "exact" : "approximate"), broadcast ?? null, now(),
    input.canon ?? null, input.certainty ?? null, broadcast !== undefined ? 1 : 0,
  );
  audit(db, "episode_meta", "episode", episodeId, { canon: input.canon, source });
  return { kept: false };
}

/** Bulk classification from a provider (e.g. a filler list). Your corrections are skipped, not replaced. */
export function importEpisodeMeta(mediaId: number, items: { episodeId: number; canon: EpisodeCanon }[], sourceName: string, db: DB = getDb()) {
  let applied = 0, kept = 0;
  db.transaction(() => {
    for (const it of items) {
      if (!one(db, `SELECT 1 FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s.media_id = ?`, it.episodeId, mediaId)) continue;
      const r = setEpisodeMeta(it.episodeId, { canon: it.canon, source: "provider", sourceName, certainty: "approximate" }, db);
      if (r.kept) kept++;
      else applied++;
    }
  })();
  return { applied, kept };
}

/** Drop your correction so the provider value (if any comes later) can apply. Undoable. */
export function clearEpisodeMeta(episodeId: number, db: DB = getDb()) {
  return deleteUndoable(db, "episode_meta", { episode_id: episodeId }, "episode classification");
}

export function getEpisodeReview(episodeId: number, db: DB = getDb()) {
  return one<{ body: string; note: string; spoiler: number; updated_at: string }>(db, `SELECT body, note, spoiler, updated_at FROM episode_review WHERE episode_id = ?`, episodeId) ?? null;
}
export function saveEpisodeReview(episodeId: number, input: { body?: string; note?: string; spoiler?: boolean; expectedUpdatedAt?: string }, db: DB = getDb()) {
  if (!one(db, `SELECT 1 FROM episode WHERE id = ?`, episodeId)) throw new RepoError("not_found", "That episode no longer exists.");
  const cur = getEpisodeReview(episodeId, db);
  if (cur && input.expectedUpdatedAt && cur.updated_at !== input.expectedUpdatedAt) throw new RepoError("conflict", "This review was changed elsewhere; reload to see the latest.", { current: cur });
  db.prepare(
    `INSERT INTO episode_review (episode_id, body, note, spoiler, created_at, updated_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(episode_id) DO UPDATE SET body = COALESCE(?, body), note = COALESCE(?, note), spoiler = COALESCE(?, spoiler), updated_at = excluded.updated_at`,
  ).run(episodeId, input.body ?? "", input.note ?? "", input.spoiler ? 1 : 0, now(), nextStamp(cur?.updated_at), input.body ?? null, input.note ?? null, input.spoiler === undefined ? null : input.spoiler ? 1 : 0);
  return getEpisodeReview(episodeId, db);
}

export function listRewatches(episodeId: number, db: DB = getDb()) {
  return all<{ id: number; uid: string; watched_on: string | null; rating: number | null; note: string; created_at: string }>(db, `SELECT id, uid, watched_on, rating, note, created_at FROM episode_rewatch WHERE episode_id = ? ORDER BY COALESCE(watched_on, created_at), id`, episodeId);
}
/** A rewatch of one episode. The first watch (and its rating) stays in the episode's own record. */
export function addRewatch(episodeId: number, input: { watchedOn?: string | null; rating?: number | null; note?: string }, db: DB = getDb()) {
  if (!one(db, `SELECT 1 FROM episode WHERE id = ?`, episodeId)) throw new RepoError("not_found", "That episode no longer exists.");
  halfStar(input.rating);
  db.prepare(`INSERT INTO episode_rewatch (uid, episode_id, watched_on, rating, note, created_at) VALUES (?,?,?,?,?,?)`).run(newUid(), episodeId, day(input.watchedOn, "date"), input.rating ?? null, (input.note ?? "").slice(0, 2000), now());
  return listRewatches(episodeId, db);
}
export function removeRewatch(id: number, db: DB = getDb()) {
  return deleteUndoable(db, "episode_rewatch", { id }, "episode rewatch");
}
