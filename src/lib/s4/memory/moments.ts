import { getDb, nowIso, type DB } from "../../db";
import { nextStamp } from "../stamp";
import { RepoError } from "../../errors";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { newUid, halfStar } from "../../repo/eco/util";
import { deleteUndoable, type Undoable } from "../../repo/eco/exactDelete";
import { visibleMask, type SpoilerLevel } from "./visibility";
import { characterVisibility, indexSubject, removeFromIndex } from "../search";
import { shieldOn } from "./visibility";

/**
 * Moment Library. Your own favourite scenes, fights, quotes, bosses and endings — words, ratings,
 * tags and links you provide (never clips). Logging needs only a title and a name; the rest is
 * optional. Moments beyond your progress are withheld on the server (see visibility.ts).
 */
export const MOMENT_KINDS = ["moment", "fight", "emotional", "introduction", "twist", "finale", "quote", "mission", "boss", "milestone", "ending", "other"] as const;
export type MomentKind = (typeof MOMENT_KINDS)[number];

export interface MomentInput {
  mediaId: number;
  title: string;
  kind?: MomentKind;
  segmentId?: number | null;
  episodeId?: number | null;
  unitId?: number | null;
  partId?: number | null;
  gameItemId?: number | null;
  positionLabel?: string | null;
  timestampSec?: number | null;
  description?: string;
  quote?: string | null;
  rating?: number | null;
  favorite?: boolean;
  spoiler?: SpoilerLevel;
  tags?: string[];
  linkUrl?: string | null;
  note?: string;
  characterIds?: number[];
}

export interface MomentView {
  id: number;
  uid: string;
  mediaId: number;
  mediaTitle: string;
  mediaType: MediaType;
  mediaHref: string;
  poster: string | null;
  kind: MomentKind;
  title: string;
  /** Null when withheld: nothing beyond the title's name and the fact a moment exists is sent. */
  withheld: boolean;
  description: string | null;
  quote: string | null;
  positionLabel: string | null;
  position: string | null;
  timestampSec: number | null;
  rating: number | null;
  favorite: boolean;
  spoiler: SpoilerLevel;
  tags: string[];
  linkUrl: string | null;
  note: string | null;
  characters: { id: number; name: string }[];
  episodeId: number | null;
  unitId: number | null;
  createdAt: string;
  updatedAt: string;
}

interface Row {
  id: number; uid: string; media_id: number; segment_id: number | null; episode_id: number | null; unit_id: number | null; part_id: number | null; game_item_id: number | null;
  position_label: string | null; timestamp_sec: number | null; kind: MomentKind; title: string; description: string; quote: string | null; rating: number | null; favorite: number;
  spoiler: SpoilerLevel; tags: string; link_url: string | null; note: string; created_at: string; updated_at: string;
  m_title: string; m_type: MediaType; poster_url: string | null; ep_label: string | null; unit_label: string | null; part_name: string | null; item_title: string | null;
}

const SELECT = `SELECT mo.*, m.title AS m_title, m.type AS m_type, m.poster_url,
  (SELECT CASE WHEN s.season_number IS NOT NULL THEN 'S' || s.season_number || ' · E' || e.number ELSE s.label || ' · E' || e.number END FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = mo.episode_id) AS ep_label,
  (SELECT u.kind || ' ' || u.number FROM reading_unit u WHERE u.id = mo.unit_id) AS unit_label,
  (SELECT name FROM story_part WHERE id = mo.part_id) AS part_name,
  (SELECT title FROM game_item WHERE id = mo.game_item_id) AS item_title
  FROM moment mo JOIN media m ON m.id = mo.media_id`;

const safeUrl = (u: string | null | undefined): string | null => {
  if (!u) return null;
  try {
    const x = new URL(u);
    if (x.protocol !== "https:" && x.protocol !== "http:") throw new Error();
    return x.toString();
  } catch {
    throw new RepoError("invalid", "Links must be http(s) addresses.");
  }
};
const cleanTags = (t: string[] | undefined) => [...new Set((t ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean))].slice(0, 20);

function checkParent(db: DB, a: Pick<MomentInput, "mediaId" | "segmentId" | "episodeId" | "unitId" | "partId" | "gameItemId">) {
  if (!db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(a.mediaId)) throw new RepoError("not_found", "That title doesn't exist.");
  const chk = (sql: string, v: number | null | undefined, what: string) => {
    if (v != null && !db.prepare(sql).get(v, a.mediaId)) throw new RepoError("invalid", `That ${what} doesn't belong to this title.`);
  };
  chk(`SELECT 1 FROM segment WHERE id = ? AND media_id = ?`, a.segmentId, "season");
  chk(`SELECT 1 FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s.media_id = ?`, a.episodeId, "episode");
  chk(`SELECT 1 FROM reading_unit WHERE id = ? AND media_id = ?`, a.unitId, "chapter/issue");
  chk(`SELECT 1 FROM story_part WHERE id = ? AND media_id = ?`, a.partId, "arc");
  chk(`SELECT 1 FROM game_item WHERE id = ? AND media_id = ?`, a.gameItemId, "quest/mission");
}

function setCharacters(db: DB, momentId: number, ids: number[] | undefined) {
  if (!ids) return;
  db.prepare(`DELETE FROM moment_character WHERE moment_id = ?`).run(momentId);
  const ins = db.prepare(`INSERT OR IGNORE INTO moment_character (moment_id, character_id) SELECT ?, id FROM character WHERE id = ?`);
  for (const c of [...new Set(ids)].slice(0, 30)) ins.run(momentId, c);
}

export function createMoment(a: MomentInput, db: DB = getDb()): MomentView {
  const title = a.title.trim();
  if (!title) throw new RepoError("invalid", "Give the moment a name.");
  checkParent(db, a);
  const at = nowIso();
  const id = db.transaction(() => {
    const r = db
      .prepare(
        `INSERT INTO moment (uid, media_id, segment_id, episode_id, unit_id, part_id, game_item_id, position_label, timestamp_sec, kind, title, description, quote, rating, favorite, spoiler, tags, link_url, note, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(newUid(), a.mediaId, a.segmentId ?? null, a.episodeId ?? null, a.unitId ?? null, a.partId ?? null, a.gameItemId ?? null, a.positionLabel?.trim() || null, a.timestampSec ?? null, a.kind ?? "moment", title, a.description ?? "", a.quote?.trim() || null, halfStar(a.rating ?? null), a.favorite ? 1 : 0, a.spoiler ?? "auto", JSON.stringify(cleanTags(a.tags)), safeUrl(a.linkUrl), a.note ?? "", at, at);
    const mid = Number(r.lastInsertRowid);
    setCharacters(db, mid, a.characterIds);
    indexSubject(db, "moment", mid);
    return mid;
  })();
  return getMoment(id, db, { shield: false })!;
}

export type MomentPatch = Partial<Omit<MomentInput, "mediaId">> & { id: number; expectUpdatedAt?: string };
/** Edit only the fields given. With `expectUpdatedAt`, refuses if someone saved a newer edit. */
export function updateMoment(p: MomentPatch, db: DB = getDb()): MomentView {
  const cur = db.prepare(`SELECT * FROM moment WHERE id = ?`).get(p.id) as Row | undefined;
  if (!cur) throw new RepoError("not_found", "That moment no longer exists.");
  if (p.expectUpdatedAt && p.expectUpdatedAt !== cur.updated_at) throw new RepoError("conflict", "This moment was changed elsewhere; reload to see the newer version.");
  checkParent(db, { mediaId: cur.media_id, segmentId: p.segmentId, episodeId: p.episodeId, unitId: p.unitId, partId: p.partId, gameItemId: p.gameItemId });
  const sets: string[] = [];
  const vals: unknown[] = [];
  const put = (col: string, v: unknown) => (sets.push(`${col} = ?`), vals.push(v));
  if (p.title !== undefined) {
    if (!p.title.trim()) throw new RepoError("invalid", "Give the moment a name.");
    put("title", p.title.trim());
  }
  if (p.kind !== undefined) put("kind", p.kind);
  if (p.segmentId !== undefined) put("segment_id", p.segmentId);
  if (p.episodeId !== undefined) put("episode_id", p.episodeId);
  if (p.unitId !== undefined) put("unit_id", p.unitId);
  if (p.partId !== undefined) put("part_id", p.partId);
  if (p.gameItemId !== undefined) put("game_item_id", p.gameItemId);
  if (p.positionLabel !== undefined) put("position_label", p.positionLabel?.trim() || null);
  if (p.timestampSec !== undefined) put("timestamp_sec", p.timestampSec);
  if (p.description !== undefined) put("description", p.description);
  if (p.quote !== undefined) put("quote", p.quote?.trim() || null);
  if (p.rating !== undefined) put("rating", halfStar(p.rating));
  if (p.favorite !== undefined) put("favorite", p.favorite ? 1 : 0);
  if (p.spoiler !== undefined) put("spoiler", p.spoiler);
  if (p.tags !== undefined) put("tags", JSON.stringify(cleanTags(p.tags)));
  if (p.linkUrl !== undefined) put("link_url", safeUrl(p.linkUrl));
  if (p.note !== undefined) put("note", p.note);
  db.transaction(() => {
    if (sets.length) {
      put("updated_at", nextStamp(cur.updated_at));
      db.prepare(`UPDATE moment SET ${sets.join(", ")} WHERE id = ?`).run(...(vals as never[]), p.id);
    }
    setCharacters(db, p.id, p.characterIds);
    indexSubject(db, "moment", p.id);
  })();
  return getMoment(p.id, db, { shield: false })!;
}

export function deleteMoment(id: number, db: DB = getDb()): Undoable {
  const m = db.prepare(`SELECT title FROM moment WHERE id = ?`).get(id) as { title: string } | undefined;
  if (!m) throw new RepoError("not_found", "That moment no longer exists.");
  const r = deleteUndoable(db, "moment", { id }, `Moment “${m.title}”`);
  removeFromIndex(db, "moment", id);
  return r;
}

function view(rows: Row[], db: DB, shield?: boolean): MomentView[] {
  const mask = visibleMask(rows.map((r) => ({ mediaId: r.media_id, episodeId: r.episode_id, unitId: r.unit_id, spoiler: r.spoiler })), db, { shield });
  const ids = rows.map((r) => r.id);
  const chars = new Map<number, { id: number; name: string }[]>();
  if (ids.length)
    for (const c of db.prepare(`SELECT mc.moment_id, c.id, c.name FROM moment_character mc JOIN character c ON c.id = mc.character_id WHERE mc.moment_id IN (${ids.map(() => "?").join(",")}) ORDER BY c.name`).all(...ids) as { moment_id: number; id: number; name: string }[])
      chars.set(c.moment_id, [...(chars.get(c.moment_id) ?? []), { id: c.id, name: c.name }]);
  return rows.map((r, k) => {
    const shown = mask[k];
    const position = [r.ep_label, r.unit_label, r.part_name, r.item_title].filter(Boolean).join(" · ") || null;
    return {
      id: r.id, uid: r.uid, mediaId: r.media_id, mediaTitle: r.m_title, mediaType: r.m_type, mediaHref: mediaHref({ id: r.media_id, type: r.m_type, title: r.m_title }), poster: r.poster_url,
      kind: shown ? r.kind : "moment",
      // Withheld: the moment's own words, characters and position stay on the server.
      title: shown ? r.title : "Hidden moment",
      withheld: !shown,
      description: shown ? r.description : null,
      quote: shown ? r.quote : null,
      positionLabel: shown ? r.position_label : null,
      position: shown ? position : null,
      timestampSec: shown ? r.timestamp_sec : null,
      rating: shown ? r.rating : null,
      favorite: Boolean(r.favorite),
      spoiler: r.spoiler,
      tags: shown ? (JSON.parse(r.tags) as string[]) : [],
      linkUrl: shown ? r.link_url : null,
      note: shown ? r.note : null,
      characters: shown ? (chars.get(r.id) ?? []) : [],
      episodeId: shown ? r.episode_id : null,
      unitId: shown ? r.unit_id : null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

export function getMoment(id: number, db: DB = getDb(), opts: { shield?: boolean } = {}): MomentView | null {
  const r = db.prepare(`${SELECT} WHERE mo.id = ?`).get(id) as Row | undefined;
  return r ? view([r], db, opts.shield)[0] : null;
}

export interface MomentQuery {
  mediaId?: number;
  kind?: MomentKind;
  tag?: string;
  characterId?: number;
  favorite?: boolean;
  listId?: number;
  q?: string;
  sort?: "recent" | "rating" | "title" | "position";
  /** Include withheld placeholders (default: withheld moments are dropped entirely). */
  includeWithheld?: boolean;
  limit?: number;
  offset?: number;
}

export function listMoments(q: MomentQuery = {}, db: DB = getDb()): { items: MomentView[]; total: number; withheld: number; tags: string[] } {
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.mediaId) (where.push(`mo.media_id = ?`), args.push(q.mediaId));
  if (q.kind) (where.push(`mo.kind = ?`), args.push(q.kind));
  if (q.favorite) where.push(`mo.favorite = 1`);
  if (q.tag) (where.push(`EXISTS (SELECT 1 FROM json_each(mo.tags) WHERE value = ?)`), args.push(q.tag.toLowerCase()));
  if (q.characterId) (where.push(`EXISTS (SELECT 1 FROM moment_character WHERE moment_id = mo.id AND character_id = ?)`), args.push(q.characterId));
  if (q.listId) (where.push(`EXISTS (SELECT 1 FROM moment_list_item WHERE moment_id = mo.id AND list_id = ?)`), args.push(q.listId));
  if (q.q?.trim()) {
    const like = `%${q.q.trim().replace(/[%_]/g, (c) => "\\" + c)}%`;
    where.push(`(mo.title LIKE ? ESCAPE '\\' OR mo.description LIKE ? ESCAPE '\\' OR mo.quote LIKE ? ESCAPE '\\' OR m.title LIKE ? ESCAPE '\\')`);
    args.push(like, like, like, like);
  }
  const order =
    q.listId ? `(SELECT position FROM moment_list_item WHERE moment_id = mo.id AND list_id = ${Number(q.listId)})`
    : q.sort === "rating" ? `mo.rating IS NULL, mo.rating DESC, mo.created_at DESC`
    : q.sort === "title" ? `mo.title COLLATE NOCASE`
    : q.sort === "position" ? `m.title COLLATE NOCASE, (SELECT s.position * 100000 + e.number FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = mo.episode_id), (SELECT sort_key FROM reading_unit WHERE id = mo.unit_id), mo.timestamp_sec, mo.id`
    : `mo.created_at DESC, mo.id DESC`;
  const rows = db.prepare(`${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${order}`).all(...args) as Row[];
  // Spoiler checks run before paging so page sizes stay honest and counts never leak details.
  const all = view(rows, db);
  const shown = q.includeWithheld ? all : all.filter((m) => !m.withheld);
  const limit = Math.min(Math.max(q.limit ?? 30, 1), 100);
  const offset = Math.max(q.offset ?? 0, 0);
  const tags = [...new Set(all.filter((m) => !m.withheld).flatMap((m) => m.tags))].sort();
  return { items: shown.slice(offset, offset + limit), total: shown.length, withheld: all.length - all.filter((m) => !m.withheld).length, tags };
}

// ---- collections ------------------------------------------------------------------------------

export function listMomentLists(db: DB = getDb()) {
  return db.prepare(`SELECT l.id, l.uid, l.name, l.note, l.created_at AS createdAt, (SELECT COUNT(*) FROM moment_list_item WHERE list_id = l.id) AS count FROM moment_list l ORDER BY l.name COLLATE NOCASE`).all() as { id: number; uid: string; name: string; note: string; createdAt: string; count: number }[];
}
export function createMomentList(name: string, note = "", db: DB = getDb()) {
  if (!name.trim()) throw new RepoError("invalid", "Name the collection.");
  const at = nowIso();
  const r = db.prepare(`INSERT INTO moment_list (uid, name, note, created_at, updated_at) VALUES (?,?,?,?,?)`).run(newUid(), name.trim(), note, at, at);
  return { id: Number(r.lastInsertRowid) };
}
export function renameMomentList(id: number, name: string, note: string | undefined, db: DB = getDb()) {
  if (!name.trim()) throw new RepoError("invalid", "Name the collection.");
  const r = db.prepare(`UPDATE moment_list SET name = ?, note = COALESCE(?, note), updated_at = ? WHERE id = ?`).run(name.trim(), note ?? null, nowIso(), id);
  if (!r.changes) throw new RepoError("not_found", "That collection no longer exists.");
}
export function deleteMomentList(id: number, db: DB = getDb()): Undoable {
  const l = db.prepare(`SELECT name FROM moment_list WHERE id = ?`).get(id) as { name: string } | undefined;
  if (!l) throw new RepoError("not_found", "That collection no longer exists.");
  // Removes the collection and its memberships only; the moments themselves stay.
  return deleteUndoable(db, "moment_list", { id }, `Moment collection “${l.name}”`);
}
export function addToMomentList(listId: number, momentId: number, db: DB = getDb()) {
  if (!db.prepare(`SELECT 1 FROM moment_list WHERE id = ?`).get(listId)) throw new RepoError("not_found", "That collection no longer exists.");
  if (!db.prepare(`SELECT 1 FROM moment WHERE id = ?`).get(momentId)) throw new RepoError("not_found", "That moment no longer exists.");
  const pos = (db.prepare(`SELECT COALESCE(MAX(position), 0) + 1 AS p FROM moment_list_item WHERE list_id = ?`).get(listId) as { p: number }).p;
  const r = db.prepare(`INSERT OR IGNORE INTO moment_list_item (list_id, moment_id, position) VALUES (?,?,?)`).run(listId, momentId, pos);
  return { added: r.changes > 0 };
}
export function removeFromMomentList(listId: number, momentId: number, db: DB = getDb()): Undoable {
  return deleteUndoable(db, "moment_list_item", { list_id: listId, moment_id: momentId }, "Removed from collection");
}
/** Reorder a collection (keyboard/drag alternative: move up/down). */
export function moveInMomentList(listId: number, momentId: number, dir: -1 | 1, db: DB = getDb()) {
  const items = db.prepare(`SELECT moment_id, position FROM moment_list_item WHERE list_id = ? ORDER BY position`).all(listId) as { moment_id: number; position: number }[];
  const i = items.findIndex((x) => x.moment_id === momentId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= items.length) return { moved: false };
  db.transaction(() => {
    const up = db.prepare(`UPDATE moment_list_item SET position = ? WHERE list_id = ? AND moment_id = ?`);
    up.run(items[j].position, listId, items[i].moment_id);
    up.run(items[i].position, listId, items[j].moment_id);
  })();
  return { moved: true };
}

/** Top-rated moments (your ratings on moments themselves), spoiler-checked. */
export function momentRanking(opts: { mediaId?: number; limit?: number } = {}, db: DB = getDb()) {
  return listMoments({ mediaId: opts.mediaId, sort: "rating", limit: opts.limit ?? 20 }, db).items.filter((m) => m.rating != null);
}

/** Title picker options and, for one title, the episodes/chapters to attach a moment to (paged). */
export function momentTargets(mediaId: number, opts: { q?: string; limit?: number } = {}, db: DB = getDb()) {
  const limit = Math.min(opts.limit ?? 60, 200);
  const like = `%${(opts.q ?? "").trim()}%`;
  const episodes = db
    .prepare(
      `SELECT e.id, COALESCE(s.label, 'Season ' || s.season_number) AS seg, e.number, e.title FROM episode e JOIN segment s ON s.id = e.segment_id
        WHERE s.media_id = ? AND (? = '%%' OR e.title LIKE ? OR CAST(e.number AS TEXT) LIKE ?) ORDER BY s.position, e.number LIMIT ?`,
    )
    .all(mediaId, like, like, like, limit) as { id: number; seg: string | null; number: number; title: string | null }[];
  const units = db
    .prepare(`SELECT id, kind, number, title FROM reading_unit WHERE media_id = ? AND (? = '%%' OR title LIKE ? OR CAST(number AS TEXT) LIKE ?) ORDER BY sort_key LIMIT ?`)
    .all(mediaId, like, like, like, limit) as { id: number; kind: string; number: number; title: string | null }[];
  const all = db.prepare(`SELECT DISTINCT c.id, c.name FROM character c JOIN character_role r ON r.character_id = c.id WHERE r.media_id = ? ORDER BY c.name LIMIT 200`).all(mediaId) as { id: number; name: string }[];
  // Characters you haven't met yet aren't offered (their names would be spoilers).
  const vis = characterVisibility(db, all.map((c) => c.id), shieldOn(db));
  const characters = all.filter((c) => vis.get(c.id));
  // Episodes/chapters beyond your progress are offered by number only (no titles).
  const epMask = visibleMask(episodes.map((e) => ({ mediaId, episodeId: e.id })), db);
  const unitMask = visibleMask(units.map((u) => ({ mediaId, unitId: u.id })), db);
  return { episodes: episodes.map((e, k) => (epMask[k] ? e : { ...e, title: null })), units: units.map((u, k) => (unitMask[k] ? u : { ...u, title: null })), characters };
}
