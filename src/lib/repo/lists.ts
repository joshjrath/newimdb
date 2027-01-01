import { deleteUndoable, deleteManyUndoable } from "./eco/exactDelete";
import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../db";
import type { MediaType } from "../domain/types";
import { RepoError } from "../errors";
import { audit } from "./audit";
import { noteListDeleted, noteListItemsChange } from "../s5/bridge/hooks";

/**
 * Your own lists: any mix of movies, shows and anime (an MCU list, "Comfort shows"…),
 * in your own order or sorted by release, when you watched, rating or title. A list's
 * progress counts each movie as watched or not, and each show by how much of it you've seen.
 */

import { LIST_SORTS, type ListItemView, type ListSort, type ListSummary } from "../domain/lists";
export { LIST_SORTS, type ListItemView, type ListSort, type ListSummary };

const UNAIRED = `(COALESCE(a.state, 'unwatched') = 'unwatched' AND a.rating IS NULL AND (
    e.air_date = 'TBA'
    OR (length(e.air_date) = 4 AND (CAST(e.air_date AS INTEGER) > CAST(strftime('%Y', 'now') AS INTEGER) OR (CAST(e.air_date AS INTEGER) = CAST(strftime('%Y', 'now') AS INTEGER) AND (e.title IS NULL OR trim(e.title) = '' OR lower(e.title) GLOB 'episode*[0-9]*'))))
    OR (length(e.air_date) >= 10 AND substr(e.air_date, 1, 10) > date('now'))))`;

const ORDER: Record<ListSort, (a: ListItemView, b: ListItemView) => number> = {
  manual: (a, b) => a.position - b.position,
  // To the day when known (Supergirl in June before Lanterns in August), else by year.
  release: (a, b) => (a.releaseDate ?? (a.year ? `${a.year}-12-31` : "9999")).localeCompare(b.releaseDate ?? (b.year ? `${b.year}-12-31` : "9999")) || a.position - b.position,
  watched: (a, b) => (a.watchedOn ?? "9999").localeCompare(b.watchedOn ?? "9999") || a.position - b.position,
  rating: (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.position - b.position,
  // a tie goes to the title more people rated
  imdb: (a, b) => (b.imdbRating ?? -1) - (a.imdbRating ?? -1) || (b.imdbVotes ?? 0) - (a.imdbVotes ?? 0) || a.position - b.position,
  episodes: (a, b) => b.episodeCount - a.episodeCount || a.position - b.position,
  title: (a, b) => a.title.localeCompare(b.title),
  added: (a, b) => b.position - a.position,
};

/**
 * Smart collections: their items come from rules over your library, evaluated when shown
 * (nothing is copied, so they never go stale). Rules only read; they never change a title.
 */
export interface SmartRules {
  types?: MediaType[];
  statuses?: string[];
  minRating?: number;
  maxRating?: number;
  genres?: string[];
  tags?: string[];
  yearFrom?: number;
  yearTo?: number;
  franchiseId?: number;
  unrated?: boolean;
  limit?: number;
}
export function smartIds(rules: SmartRules, db: DB = getDb()): number[] {
  const w: string[] = [];
  const a: unknown[] = [];
  const inList = (col: string, vals: unknown[]) => (w.push(`${col} IN (${vals.map(() => "?").join(",")})`), a.push(...vals));
  if (rules.types?.length) inList("m.type", rules.types);
  if (rules.statuses?.length) inList("COALESCE(r.status, 'none')", rules.statuses);
  if (rules.minRating != null) w.push("r.rating >= ?"), a.push(rules.minRating);
  if (rules.maxRating != null) w.push("r.rating <= ?"), a.push(rules.maxRating);
  if (rules.unrated) w.push("r.rating IS NULL");
  if (rules.yearFrom != null) w.push("m.year >= ?"), a.push(rules.yearFrom);
  if (rules.yearTo != null) w.push("m.year <= ?"), a.push(rules.yearTo);
  if (rules.genres?.length) w.push(`EXISTS (SELECT 1 FROM json_each(m.genres) j WHERE lower(j.value) IN (${rules.genres.map(() => "?").join(",")}))`), a.push(...rules.genres.map((g) => g.toLowerCase()));
  if (rules.tags?.length) w.push(`EXISTS (SELECT 1 FROM media_tag mt JOIN tag t ON t.id = mt.tag_id WHERE mt.media_id = m.id AND lower(t.name) IN (${rules.tags.map(() => "?").join(",")}))`), a.push(...rules.tags.map((g) => g.toLowerCase()));
  if (rules.franchiseId != null) w.push(`m.id IN (SELECT media_id FROM franchise_member WHERE franchise_id = ?)`), a.push(rules.franchiseId);
  const limit = Math.min(Math.max(rules.limit ?? 500, 1), 2000);
  return (db.prepare(`SELECT m.id FROM media m LEFT JOIN review r ON r.media_id = m.id ${w.length ? `WHERE ${w.join(" AND ")}` : ""} ORDER BY r.rating DESC, m.title LIMIT ${limit}`).all(...a) as { id: number }[]).map((r) => r.id);
}
function listMeta(db: DB, id: number): { kind: string; rules: SmartRules | null; coverUrl: string | null; favorite: boolean; note: string } {
  const hasKind = db.prepare(`SELECT 1 FROM pragma_table_info('list') WHERE name = 'kind'`).get();
  if (!hasKind) return { kind: "manual", rules: null, coverUrl: null, favorite: false, note: "" };
  const r = db.prepare(`SELECT kind, rules, cover_url, favorite, note FROM list WHERE id = ?`).get(id) as { kind: string; rules: string | null; cover_url: string | null; favorite: number; note: string } | undefined;
  let rules: SmartRules | null = null;
  try {
    rules = r?.rules ? (JSON.parse(r.rules) as SmartRules) : null;
  } catch {}
  return { kind: r?.kind ?? "manual", rules, coverUrl: r?.cover_url ?? null, favorite: Boolean(r?.favorite), note: r?.note ?? "" };
}
export function createSmartList(input: { name: string; description?: string; rules: SmartRules; sort?: ListSort }, db = getDb()): number {
  const id = createList({ name: input.name, description: input.description, sort: input.sort ?? "rating" }, db);
  db.prepare(`UPDATE list SET kind = 'smart', rules = ? WHERE id = ?`).run(JSON.stringify(input.rules), id);
  return id;
}
export function setListMeta(id: number, patch: { rules?: SmartRules; coverUrl?: string | null; favorite?: boolean; note?: string }, db = getDb()) {
  requireList(db, id);
  if (patch.rules) db.prepare(`UPDATE list SET rules = ? WHERE id = ? AND kind = 'smart'`).run(JSON.stringify(patch.rules), id);
  if (patch.coverUrl !== undefined) db.prepare(`UPDATE list SET cover_url = ? WHERE id = ?`).run(patch.coverUrl, id);
  if (patch.favorite !== undefined) db.prepare(`UPDATE list SET favorite = ? WHERE id = ?`).run(patch.favorite ? 1 : 0, id);
  if (patch.note !== undefined) db.prepare(`UPDATE list SET note = ? WHERE id = ?`).run(patch.note.slice(0, 4000), id);
  touch(db, id);
}
export const setListItemNote = (id: number, mediaId: number, note: string, db = getDb()) => void db.prepare(`UPDATE list_item SET note = ? WHERE list_id = ? AND media_id = ?`).run(note.slice(0, 2000), id, mediaId);

function items(db: DB, listId: number): ListItemView[] {
  const meta = listMeta(db, listId);
  if (meta.kind === "smart" && meta.rules) {
    const ids = smartIds(meta.rules, db);
    // Same shape as a manual list, positions from the rule order.
    const tmp = `(SELECT value AS media_id, key AS position, '' AS added_at FROM json_each('${JSON.stringify(ids)}'))`;
    return itemsFrom(db, tmp, null);
  }
  return itemsFrom(db, "list_item", listId);
}

function itemsFrom(db: DB, source: string, listId: number | null): ListItemView[] {
  const rows = db
    .prepare(
      `SELECT li.media_id AS mediaId, li.position, m.type, m.title, m.year, m.poster_url AS posterUrl, r.rating, r.status,
              COALESCE(m.imdb_rating, CASE WHEN m.third_party_rating_source = 'IMDb' THEN m.third_party_rating END) AS imdbRating, m.imdb_votes AS imdbVotes,
              CASE WHEN m.type = 'movie' THEN 1 ELSE (SELECT COUNT(*) FROM segment s JOIN episode e ON e.segment_id = s.id WHERE s.media_id = m.id) END AS episodeCount,
              COALESCE(m.release_date, (SELECT MIN(substr(e.air_date, 1, 10)) FROM segment s JOIN episode e ON e.segment_id = s.id WHERE s.media_id = m.id AND length(e.air_date) >= 10)) AS releaseDate,
              COALESCE(r.watched_on, r.last_watched_at) AS watchedOn, r.watched_on AS watchedDate,
              (SELECT SUM(a.state = 'watched') FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = m.id) AS watched,
              (SELECT COUNT(e.id) - SUM(COALESCE(a.state, '') = 'skipped') - SUM(${UNAIRED}) - SUM(m.type = 'anime' AND COALESCE(a.filler, 0) = 1 AND COALESCE(a.state, 'unwatched') = 'unwatched' AND a.rating IS NULL AND NOT COALESCE(${UNAIRED}, 0)) FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = m.id) AS total
       FROM ${source} li JOIN media m ON m.id = li.media_id LEFT JOIN review r ON r.media_id = m.id ${listId == null ? "" : "WHERE li.list_id = ?"}`,
    )
    .all(...(listId == null ? [] : [listId])) as (Omit<ListItemView, "done"> & { watched: number | null; total: number | null; watchedDate: string | null })[];
  return rows.map(({ watchedDate, ...r }) => {
    const movieDone = r.rating != null || r.status === "completed" || Boolean(watchedDate);
    const done = r.type === "movie" || !r.total ? (r.type === "movie" ? (movieDone ? 1 : 0) : r.status === "completed" ? 1 : 0) : Math.min(1, (r.watched ?? 0) / r.total);
    return { ...r, watched: r.watched ?? 0, total: r.total ?? 0, done };
  });
}

const summaryOf = (l: { id: number; name: string; description: string; sort: ListSort; updated_at: string }, its: ListItemView[], db?: DB): ListSummary => ({
  id: l.id,
  name: l.name,
  description: l.description,
  sort: l.sort,
  count: its.length,
  percent: its.length ? Math.round((its.reduce((a, i) => a + i.done, 0) / its.length) * 1000) / 10 : 0,
  finished: its.filter((i) => i.done >= 1).length,
  posters: [...its].sort(ORDER[l.sort]).slice(0, 4).map((i) => i.posterUrl),
  updatedAt: l.updated_at,
  ...(db ? (({ kind, coverUrl, favorite, note, rules }) => ({ kind, coverUrl, favorite, note, rules }))(listMeta(db, l.id)) : {}),
});

export function listLists(db = getDb()): ListSummary[] {
  const ls = db.prepare(`SELECT id, name, description, COALESCE(sort_key, sort) AS sort, updated_at FROM list ORDER BY position IS NOT NULL, position, updated_at DESC`).all() as { id: number; name: string; description: string; sort: ListSort; updated_at: string }[];
  return ls.map((l) => summaryOf(l, items(db, l.id), db));
}

export function getList(id: number, db = getDb()): (ListSummary & { items: ListItemView[] }) | null {
  const l = db.prepare(`SELECT id, name, description, COALESCE(sort_key, sort) AS sort, updated_at FROM list WHERE id = ?`).get(id) as { id: number; name: string; description: string; sort: ListSort; updated_at: string } | undefined;
  if (!l) return null;
  const its = items(db, id).sort(ORDER[l.sort]);
  return { ...summaryOf(l, its, db), items: its };
}

const requireList = (db: DB, id: number) => {
  if (!db.prepare(`SELECT 1 FROM list WHERE id = ?`).get(id)) throw new RepoError("not_found", "That list no longer exists.");
};
const touch = (db: DB, id: number) => db.prepare(`UPDATE list SET updated_at = ? WHERE id = ?`).run(nowIso(), id);

export function createList(input: { name: string; description?: string; sort?: ListSort; mediaIds?: number[] }, db = getDb()): number {
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) throw new RepoError("invalid", "Give the list a name.");
  const now = nowIso();
  const { id } = db.prepare(`INSERT INTO list (name, description, sort, sort_key, created_at, updated_at) VALUES (?, ?, 'manual', ?, ?, ?) RETURNING id`).get(name, input.description?.trim() ?? "", input.sort ?? "manual", now, now) as { id: number };
  if (input.mediaIds?.length) addToList(id, input.mediaIds, db);
  audit(db, "create", "list", id, { name });
  return id;
}

export function updateList(id: number, patch: { name?: string; description?: string; sort?: ListSort }, db = getDb()) {
  requireList(db, id);
  if (patch.name !== undefined) {
    const n = patch.name.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!n) throw new RepoError("invalid", "Give the list a name.");
    db.prepare(`UPDATE list SET name = ? WHERE id = ?`).run(n, id);
  }
  if (patch.description !== undefined) db.prepare(`UPDATE list SET description = ? WHERE id = ?`).run(patch.description.trim().slice(0, 2000), id);
  if (patch.sort) db.prepare(`UPDATE list SET sort_key = ? WHERE id = ?`).run(patch.sort, id);
  touch(db, id);
}

/** Deletes a list (the titles stay in the library). Undo brings back the list and every item in order. */
export function deleteList(id: number, db = getDb()) {
  requireList(db, id);
  noteListDeleted(id, db); // bridge feeds see the removals
  const r = deleteUndoable(db, "list", { id }, "list");
  audit(db, "delete", "list", id);
  return r;
}

/** Adds to the end, skipping titles already on the list. Returns how many were added. */
export function addToList(id: number, mediaIds: number[], db = getDb()): number {
  requireList(db, id);
  let pos = (db.prepare(`SELECT COALESCE(MAX(position), 0) n FROM list_item WHERE list_id = ?`).get(id) as { n: number }).n;
  const ins = db.prepare(`INSERT OR IGNORE INTO list_item (list_id, media_id, position, added_at) SELECT ?, id, ?, ? FROM media WHERE id = ?`);
  let added = 0;
  db.transaction(() => {
    for (const m of mediaIds) added += ins.run(id, ++pos, nowIso(), m).changes;
    touch(db, id);
  })();
  return added;
}

/** Removes titles from a list; the returned undo token puts them back in their exact positions. */
export function removeFromList(id: number, mediaIds: number[], db = getDb()) {
  requireList(db, id);
  const before = db.prepare(`SELECT updated_at FROM list WHERE id = ?`).get(id) as { updated_at: string };
  const r = deleteManyUndoable(db, [...new Set(mediaIds)].map((m) => ({ table: "list_item", pk: { list_id: id, media_id: m } })), "list items", { table: "list", pk: { id }, column: "updated_at", value: before.updated_at });
  touch(db, id);
  noteListItemsChange(id, [...new Set(mediaIds)], "delete", db); // bridge feeds see the removals
  return r;
}

/** Your own order: the ids in the order you want them (switches the list to "My order"). */
export function reorderList(id: number, mediaIds: number[], db = getDb()) {
  requireList(db, id);
  const set = db.prepare(`UPDATE list_item SET position = ? WHERE list_id = ? AND media_id = ?`);
  db.transaction(() => {
    mediaIds.forEach((m, i) => set.run(i + 1, id, m));
    db.prepare(`UPDATE list SET sort_key = 'manual' WHERE id = ?`).run(id);
    touch(db, id);
  })();
}

/** Which of your lists a title is on (for the "Add to list" menu). */
/** Your own order for your lists (lists you leave out keep their place after these). */
export function reorderLists(ids: number[], db = getDb()) {
  db.transaction(() => {
    const set = db.prepare(`UPDATE list SET position = ? WHERE id = ?`);
    [...new Set(ids)].forEach((id, i) => set.run(i + 1, id));
  })();
}

export function listsFor(mediaId: number, db = getDb()): number[] {
  return (db.prepare(`SELECT list_id FROM list_item WHERE media_id = ?`).all(mediaId) as { list_id: number }[]).map((r) => r.list_id);
}

/* ---------------- sharing (opt-in, per list) ---------------- */

export interface SharedItem {
  n: number;
  type: MediaType;
  title: string;
  year: number | null;
  releaseDate: string | null;
  posterUrl: string | null;
  watched: boolean;
  /** Only when you chose to share ratings. */
  rating: number | null;
}

export interface SharedList {
  name: string;
  description: string;
  count: number;
  finished: number;
  percent: number;
  showRatings: boolean;
  items: SharedItem[];
}

export function shareState(id: number, db = getDb()): { token: string | null; ratings: boolean } {
  const r = db.prepare(`SELECT share_token, share_ratings FROM list WHERE id = ?`).get(id) as { share_token: string | null; share_ratings: number } | undefined;
  return { token: r?.share_token ?? null, ratings: Boolean(r?.share_ratings) };
}

/** Turn sharing on (a new unguessable link), change what it shows, or turn it off (the link dies). */
export function setSharing(id: number, opts: { on: boolean; ratings?: boolean }, db = getDb()): { token: string | null; ratings: boolean } {
  requireList(db, id);
  if (!opts.on) db.prepare(`UPDATE list SET share_token = NULL WHERE id = ?`).run(id);
  else {
    const cur = shareState(id, db);
    const token = cur.token ?? crypto.randomBytes(18).toString("base64url");
    db.prepare(`UPDATE list SET share_token = ?, share_ratings = ? WHERE id = ?`).run(token, opts.ratings ?? cur.ratings ? 1 : 0, id);
  }
  audit(db, opts.on ? "share_list" : "unshare_list", "list", id, { ratings: opts.ratings });
  return shareState(id, db);
}

/** What someone with the link sees: titles, posters, dates and progress. Never reviews or anything else. */
export function getSharedList(token: string, db = getDb()): SharedList | null {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const row = db.prepare(`SELECT id, share_ratings FROM list WHERE share_token = ?`).get(token) as { id: number; share_ratings: number } | undefined;
  if (!row) return null;
  const l = getList(row.id, db)!;
  const showRatings = Boolean(row.share_ratings);
  return {
    name: l.name,
    description: l.description,
    count: l.count,
    finished: l.finished,
    percent: l.percent,
    showRatings,
    items: l.items.map((i, n) => ({
      n: n + 1,
      type: i.type,
      title: i.title,
      year: i.year,
      releaseDate: i.releaseDate,
      posterUrl: i.posterUrl,
      watched: i.done >= 1,
      rating: showRatings ? i.rating : null,
    })),
  };
}
