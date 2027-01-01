import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, halfStar, mediaRef, newUid, now, one } from "../../repo/eco/util";
import type { Certainty, Provenance } from "../contracts";
import { rangeReached, revealCtx, type RevealCtx } from "./reveal";

/**
 * Sagas, arcs and parts of a long series. A part covers one or more episode ranges (or
 * reading-unit ranges for manga), so split cours, overlapping arcs and odd numbering all fit.
 * The older `arc` table (first_ep/last_ep, made on the episodes page) is read alongside, never
 * moved or rewritten.
 */
export type PartKind = "saga" | "arc" | "part" | "season_arc";
export type Canon = "canon" | "filler" | "mixed" | "original" | "unknown";
export const PART_KINDS: PartKind[] = ["saga", "arc", "part", "season_arc"];
export const CANONS: Canon[] = ["canon", "filler", "mixed", "original", "unknown"];

export interface PartRange {
  id: number;
  fromEpisodeId: number | null;
  toEpisodeId: number | null;
  fromUnitId: number | null;
  toUnitId: number | null;
  /** Main-order positions (episodes) — null when an end is a special/outside the main order. */
  from: number | null;
  to: number | null;
  label: string;
}
export interface StoryPartView {
  id: number;
  uid: string | null;
  kind: PartKind;
  /** Null when withheld by the Spoiler Shield. */
  name: string | null;
  withheld: boolean;
  parentId: number | null;
  position: number;
  canon: Canon;
  continuity: string;
  source: Provenance;
  certainty: Certainty;
  note: string | null;
  ranges: PartRange[];
  episodes: number;
  watched: number;
  /** Your rating of the part itself (Rating Lab subject 'story_part'); separate from episode ratings. */
  rating: number | null;
  review: string | null;
  favorite: boolean;
  /** True for the older arcs (read-only here; edit them on the episodes page). */
  legacy: boolean;
  children: StoryPartView[];
}

interface EpRow { id: number; pos: number; state: string }

function mainEpisodes(db: DB, mediaId: number): EpRow[] {
  return all<EpRow>(
    db,
    `SELECT e.id, ROW_NUMBER() OVER (ORDER BY s.position, s.id, e.number, e.id) AS pos, COALESCE(a.state, 'unwatched') AS state
       FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN episode_assessment a ON a.episode_id = e.id
      WHERE s.media_id = ? AND s.kind IN ('season','cour') ORDER BY pos`,
    mediaId,
  );
}

function epLabel(db: DB, episodeId: number | null) {
  if (!episodeId) return "";
  const r = one<{ number: number; label: string; kind: string }>(db, `SELECT e.number, s.label, s.kind FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?`, episodeId);
  return r ? `${r.label} · Ep ${r.number}` : "";
}
function unitLabel(db: DB, unitId: number | null) {
  if (!unitId) return "";
  const r = one<{ kind: string; number: number }>(db, `SELECT kind, number FROM reading_unit WHERE id = ?`, unitId);
  return r ? `${r.kind[0].toUpperCase()}${r.kind.slice(1)} ${r.number}` : "";
}

/** Every part of a title, nested (sagas → arcs), spoiler-filtered. */
export function listParts(mediaId: number, db: DB = getDb(), ctx: RevealCtx = revealCtx(mediaId, db)): StoryPartView[] {
  const eps = mainEpisodes(db, mediaId);
  const posOf = new Map(eps.map((e) => [e.id, e.pos]));
  const byPos = eps; // index pos-1
  const count = (from: number | null, to: number | null) => {
    if (from == null || to == null) return { n: 0, w: 0, seen: 0 };
    let n = 0, w = 0, seen = 0;
    for (let p = Math.min(from, to); p <= Math.max(from, to) && p <= byPos.length; p++) {
      n++;
      if (byPos[p - 1]?.state !== "unwatched") w++;
      if (byPos[p - 1]?.state === "watched") seen++;
    }
    return { n, w, seen };
  };
  const rows = all<Record<string, unknown>>(
    db,
    `SELECT p.*, r.rating, r.review, r.favorite FROM story_part p LEFT JOIN subject_rating r ON r.subject = 'story_part' AND r.subject_id = p.id
      WHERE p.media_id = ? ORDER BY p.position, p.id`,
    mediaId,
  );
  const ranges = all<Record<string, number | null>>(db, `SELECT r.* FROM story_part_range r JOIN story_part p ON p.id = r.part_id WHERE p.media_id = ? ORDER BY r.part_id, r.position, r.id`, mediaId);
  const views = new Map<number, StoryPartView>();
  for (const r of rows) {
    const rs: PartRange[] = ranges
      .filter((x) => x.part_id === r.id)
      .map((x) => ({
        id: Number(x.id), fromEpisodeId: x.from_episode_id, toEpisodeId: x.to_episode_id, fromUnitId: x.from_unit_id, toUnitId: x.to_unit_id,
        from: x.from_episode_id ? (posOf.get(x.from_episode_id) ?? null) : null,
        to: x.to_episode_id ? (posOf.get(x.to_episode_id) ?? null) : null,
        label: x.from_episode_id ? `${epLabel(db, x.from_episode_id)} – ${epLabel(db, x.to_episode_id)}` : `${unitLabel(db, x.from_unit_id)} – ${unitLabel(db, x.to_unit_id)}`,
      }));
    let n = 0, w = 0, seen = 0;
    for (const x of rs) {
      const c = count(x.from, x.to);
      n += c.n;
      w += c.w;
      seen += c.seen;
    }
    const start = rs.map((x) => x.from).filter((x): x is number => x != null).sort((a, b) => a - b)[0] ?? null;
    const source = r.source as Provenance;
    // Your own parts are yours to see; provider/imported names are spoilers until you reach them.
    // Reached: its first episode is within your progress (guard rule), or you watched (not merely
    // skipped) an episode inside it.
    const reached = source === "user" || rangeReached(ctx, start) || (n > 0 && seen > 0);
    views.set(Number(r.id), {
      id: Number(r.id), uid: String(r.uid), kind: r.kind as PartKind, name: reached ? String(r.name) : null, withheld: !reached,
      parentId: (r.parent_id as number) ?? null, position: Number(r.position), canon: r.canon as Canon, continuity: String(r.continuity),
      source, certainty: r.certainty as Certainty, note: reached ? String(r.note ?? "") : null, ranges: reached ? rs : rs.map((x) => ({ ...x, label: "" })),
      episodes: n, watched: w, rating: (r.rating as number) ?? null, review: reached ? ((r.review as string) ?? null) : null, favorite: Boolean(r.favorite), legacy: false, children: [],
    });
  }
  // Older arcs: yours (typed on the episodes page), in the same main-order positions.
  for (const a of all<{ id: number; name: string; first_ep: number; last_ep: number }>(db, `SELECT id, name, first_ep, last_ep FROM arc WHERE media_id = ? ORDER BY first_ep`, mediaId)) {
    const c = count(a.first_ep, a.last_ep);
    views.set(-a.id, {
      id: -a.id, uid: null, kind: "arc", name: a.name, withheld: false, parentId: null, position: a.first_ep, canon: "unknown", continuity: "main", source: "user", certainty: "exact", note: "",
      ranges: [{ id: -a.id, fromEpisodeId: byPos[a.first_ep - 1]?.id ?? null, toEpisodeId: byPos[Math.min(a.last_ep, byPos.length) - 1]?.id ?? null, fromUnitId: null, toUnitId: null, from: a.first_ep, to: a.last_ep, label: `Episodes ${a.first_ep}–${a.last_ep}` }],
      episodes: c.n, watched: c.w, rating: null, review: null, favorite: false, legacy: true, children: [],
    });
  }
  const roots: StoryPartView[] = [];
  for (const v of views.values()) {
    const parent = v.parentId != null ? views.get(v.parentId) : undefined;
    if (parent) parent.children.push(v);
    else roots.push(v);
  }
  const startOf = (v: StoryPartView) => v.ranges.map((x) => x.from ?? Infinity).sort((a, b) => a - b)[0] ?? v.position;
  const sort = (list: StoryPartView[]) => {
    list.sort((a, b) => a.position - b.position || startOf(a) - startOf(b) || a.id - b.id);
    for (const v of list) sort(v.children);
  };
  sort(roots);
  // Sagas roll up their arcs' counts when they have no ranges of their own.
  for (const v of roots) if (!v.ranges.length && v.children.length) {
    v.episodes = v.children.reduce((s, c) => s + c.episodes, 0);
    v.watched = v.children.reduce((s, c) => s + c.watched, 0);
  }
  return roots;
}

export interface PartInput {
  mediaId: number;
  name: string;
  kind?: PartKind;
  parentId?: number | null;
  position?: number;
  canon?: Canon;
  continuity?: string;
  certainty?: Certainty;
  note?: string;
  ranges?: { fromEpisodeId?: number; toEpisodeId?: number; fromUnitId?: number; toUnitId?: number }[];
}

function checkRanges(db: DB, mediaId: number, ranges: NonNullable<PartInput["ranges"]>) {
  for (const r of ranges) {
    const eps = [r.fromEpisodeId, r.toEpisodeId].filter((x): x is number => x != null);
    const units = [r.fromUnitId, r.toUnitId].filter((x): x is number => x != null);
    if (!(eps.length === 2 || units.length === 2)) throw new RepoError("invalid", "Each range needs a first and a last episode (or chapter).");
    for (const e of eps) if (!one(db, `SELECT 1 FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s.media_id = ?`, e, mediaId)) throw new RepoError("invalid", "That episode isn't part of this title.");
    for (const u of units) if (!one(db, `SELECT 1 FROM reading_unit WHERE id = ? AND media_id = ?`, u, mediaId)) throw new RepoError("invalid", "That chapter isn't part of this title.");
  }
}

export function createPart(input: PartInput, db: DB = getDb()) {
  mediaRef(db, input.mediaId);
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new RepoError("invalid", "Give it a name.");
  if (input.parentId != null && !one(db, `SELECT 1 FROM story_part WHERE id = ? AND media_id = ?`, input.parentId, input.mediaId)) throw new RepoError("invalid", "That saga isn't part of this title.");
  checkRanges(db, input.mediaId, input.ranges ?? []);
  const id = db.transaction(() => {
    const pos = input.position ?? Number((one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) + 1 AS n FROM story_part WHERE media_id = ?`, input.mediaId))!.n);
    const { id } = db
      .prepare(`INSERT INTO story_part (uid, media_id, parent_id, kind, name, position, canon, continuity, source, certainty, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,'user',?,?,?,?) RETURNING id`)
      .get(newUid(), input.mediaId, input.parentId ?? null, input.kind ?? "arc", name, pos, input.canon ?? "unknown", input.continuity ?? "main", input.certainty ?? "exact", input.note ?? "", now(), now()) as { id: number };
    const ins = db.prepare(`INSERT INTO story_part_range (part_id, from_episode_id, to_episode_id, from_unit_id, to_unit_id, position) VALUES (?,?,?,?,?,?)`);
    (input.ranges ?? []).forEach((r, i) => ins.run(id, r.fromEpisodeId ?? null, r.toEpisodeId ?? null, r.fromUnitId ?? null, r.toUnitId ?? null, i));
    audit(db, "create_story_part", "media", input.mediaId, { id, name });
    return id;
  })();
  return { id, parts: listParts(input.mediaId, db) };
}

export function updatePart(id: number, patch: Partial<Omit<PartInput, "mediaId">>, db: DB = getDb()) {
  const row = one<{ media_id: number }>(db, `SELECT media_id FROM story_part WHERE id = ?`, id);
  if (!row) throw new RepoError("not_found", "That arc no longer exists.");
  if (patch.parentId === id) throw new RepoError("invalid", "A part can't contain itself.");
  db.transaction(() => {
    const cols: Record<string, string> = { name: "name", kind: "kind", parentId: "parent_id", position: "position", canon: "canon", continuity: "continuity", certainty: "certainty", note: "note" };
    const ent = Object.entries(patch).filter(([k, v]) => k in cols && v !== undefined);
    // Editing a provider/imported part makes it yours (your correction is never overwritten by a refresh).
    if (ent.length) db.prepare(`UPDATE story_part SET ${ent.map(([k]) => `${cols[k]} = ?`).join(", ")}, source = 'user', updated_at = ? WHERE id = ?`).run(...ent.map(([k, v]) => (k === "name" ? String(v).trim().slice(0, 120) : v)), now(), id);
    if (patch.ranges) {
      checkRanges(db, row.media_id, patch.ranges);
      db.prepare(`DELETE FROM story_part_range WHERE part_id = ?`).run(id);
      const ins = db.prepare(`INSERT INTO story_part_range (part_id, from_episode_id, to_episode_id, from_unit_id, to_unit_id, position) VALUES (?,?,?,?,?,?)`);
      patch.ranges.forEach((r, i) => ins.run(id, r.fromEpisodeId ?? null, r.toEpisodeId ?? null, r.fromUnitId ?? null, r.toUnitId ?? null, i));
    }
  })();
  return listParts(row.media_id, db);
}

/** Deletes a part (its ranges go with it); Undo restores it exactly. Sub-arcs stay, unparented. */
export function deletePart(id: number, db: DB = getDb()) {
  const row = one<{ media_id: number }>(db, `SELECT media_id FROM story_part WHERE id = ?`, id);
  if (!row) throw new RepoError("not_found", "That arc no longer exists.");
  const r = deleteUndoable(db, "story_part", { id }, "arc");
  return { ...r, parts: listParts(row.media_id, db) };
}

/** Your rating/review of an arc or saga (Rating Lab subject 'story_part'). Never touches episode ratings. */
export function ratePart(id: number, input: { rating?: number | null; review?: string; favorite?: boolean }, db: DB = getDb()) {
  const row = one<{ media_id: number }>(db, `SELECT media_id FROM story_part WHERE id = ?`, id);
  if (!row) throw new RepoError("not_found", "That arc no longer exists.");
  if (input.rating !== undefined) halfStar(input.rating);
  const cur = one<{ rating: number | null; review: string; favorite: number }>(db, `SELECT rating, review, favorite FROM subject_rating WHERE subject = 'story_part' AND subject_id = ?`, id);
  const next = { rating: input.rating !== undefined ? input.rating : (cur?.rating ?? null), review: input.review !== undefined ? input.review.slice(0, 20000) : (cur?.review ?? ""), favorite: input.favorite !== undefined ? (input.favorite ? 1 : 0) : (cur?.favorite ?? 0) };
  db.transaction(() => {
    db.prepare(`INSERT INTO subject_rating (subject, subject_id, rating, review, favorite, created_at, updated_at) VALUES ('story_part', ?, ?, ?, ?, ?, ?)
                ON CONFLICT(subject, subject_id) DO UPDATE SET rating = excluded.rating, review = excluded.review, favorite = excluded.favorite, updated_at = excluded.updated_at`).run(id, next.rating, next.review, next.favorite, now(), now());
    if (input.rating !== undefined && input.rating !== (cur?.rating ?? null))
      db.prepare(`INSERT INTO rating_history (subject, subject_id, criterion, score, context, recorded_at) VALUES ('story_part', ?, NULL, ?, ?, ?)`).run(id, input.rating, cur ? "update" : "first", now());
  })();
  return listParts(row.media_id, db);
}

/** Which part contains an episode (innermost first), for the episode page and moments. */
export function partsForEpisode(mediaId: number, episodeId: number, db: DB = getDb()) {
  return all<{ id: number; kind: PartKind }>(
    db,
    `WITH pos AS (SELECT e.id, ROW_NUMBER() OVER (ORDER BY s.position, s.id, e.number, e.id) AS p FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND s.kind IN ('season','cour'))
     SELECT DISTINCT sp.id, sp.kind FROM story_part sp JOIN story_part_range r ON r.part_id = sp.id
       JOIN pos a ON a.id = r.from_episode_id JOIN pos b ON b.id = r.to_episode_id, pos me
      WHERE sp.media_id = ? AND me.id = ? AND me.p BETWEEN MIN(a.p, b.p) AND MAX(a.p, b.p)
      ORDER BY CASE sp.kind WHEN 'arc' THEN 0 WHEN 'part' THEN 1 WHEN 'season_arc' THEN 2 ELSE 3 END`,
    mediaId, mediaId, episodeId,
  );
}

export function partMedia(id: number, db: DB = getDb()): number {
  const r = one<{ media_id: number }>(db, `SELECT media_id FROM story_part WHERE id = ?`, id);
  if (!r) throw new RepoError("not_found", "That arc no longer exists.");
  return r.media_id;
}
