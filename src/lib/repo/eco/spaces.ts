import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, halfStar, mediaRef, newUid, now, one } from "./util";
import { deleteUndoable } from "./exactDelete";

/**
 * Together: private shared spaces (you and a partner, a book club, a co-op group). Everything
 * stays in your own library; members are names from your "watched with" people, not accounts.
 *
 * Shared progress is its OWN record (shared_episode / shared_unit / shared sessions). Marking an
 * episode watched alone never marks it watched together, and old "watched with" notes are never
 * reinterpreted as complete shared progress: you can import them explicitly, per title, below.
 */
export interface Space {
  id: number;
  uid: string;
  name: string;
  color: string | null;
  note: string;
  archived: boolean;
  members: { id: number; name: string }[];
  items: SpaceItem[];
}
export interface SpaceItem {
  mediaId: number;
  title: string;
  type: string;
  posterUrl: string | null;
  list: "watchlist" | "active" | "done";
  position: number;
  /** Shared progress (episodes or units marked together) vs your personal progress. */
  shared: { done: number; total: number };
  personal: { done: number; total: number };
  sharedRating: number | null;
  myRating: number | null;
}
function progress(db: ReturnType<typeof getDb>, spaceId: number, mediaId: number, type: string) {
  if (type === "tv" || type === "anime") {
    const r = one<{ total: number; mine: number; ours: number }>(
      db,
      `SELECT COUNT(e.id) total, SUM(COALESCE(a.state, '') = 'watched') mine, SUM(se.episode_id IS NOT NULL) ours FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id LEFT JOIN shared_episode se ON se.episode_id = e.id AND se.space_id = ? WHERE s.media_id = ?`,
      spaceId, mediaId,
    )!;
    return { shared: { done: r.ours ?? 0, total: r.total }, personal: { done: r.mine ?? 0, total: r.total } };
  }
  if (type === "manga" || type === "comic" || type === "book") {
    const r = one<{ total: number; mine: number; ours: number }>(
      db,
      `SELECT COUNT(u.id) total, SUM(COALESCE(k.state, '') = 'read') mine, SUM(su.unit_id IS NOT NULL) ours FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id LEFT JOIN shared_unit su ON su.unit_id = u.id AND su.space_id = ? WHERE u.media_id = ? AND u.kind <> 'collected'`,
      spaceId, mediaId,
    )!;
    if (r.total) return { shared: { done: r.ours ?? 0, total: r.total }, personal: { done: r.mine ?? 0, total: r.total } };
  }
  const st = one<{ status: string | null }>(db, `SELECT status FROM review WHERE media_id = ?`, mediaId)?.status;
  const together = one(db, `SELECT 1 FROM space_item WHERE space_id = ? AND media_id = ? AND list = 'done'`, spaceId, mediaId);
  return { shared: { done: together ? 1 : 0, total: 1 }, personal: { done: st === "completed" ? 1 : 0, total: 1 } };
}
function load(db: ReturnType<typeof getDb>, id: number): Space {
  const s = one<{ id: number; uid: string; name: string; color: string | null; note: string; archived: number }>(db, `SELECT * FROM space WHERE id = ?`, id);
  if (!s) throw new RepoError("not_found", "That space no longer exists.");
  const members = all<{ id: number; name: string }>(db, `SELECT p.id, p.name FROM space_member sm JOIN person p ON p.id = sm.person_id WHERE sm.space_id = ? ORDER BY p.name`, id);
  const items = all<{ media_id: number; title: string; type: string; poster_url: string | null; list: SpaceItem["list"]; position: number; my: number | null }>(
    db,
    `SELECT si.media_id, m.title, m.type, m.poster_url, si.list, si.position, r.rating my FROM space_item si JOIN media m ON m.id = si.media_id LEFT JOIN review r ON r.media_id = m.id WHERE si.space_id = ? ORDER BY si.list, si.position`,
    id,
  ).map((r) => ({
    mediaId: r.media_id, title: r.title, type: r.type, posterUrl: r.poster_url, list: r.list, position: r.position, myRating: r.my,
    sharedRating: one<{ rating: number | null }>(db, `SELECT rating FROM shared_rating WHERE space_id = ? AND media_id = ? AND rater = 'together'`, id, r.media_id)?.rating ?? null,
    ...progress(db, id, r.media_id, r.type),
  }));
  return { id: s.id, uid: s.uid, name: s.name, color: s.color, note: s.note, archived: Boolean(s.archived), members, items };
}
export const listSpaces = (db = getDb()): Space[] => all<{ id: number }>(db, `SELECT id FROM space ORDER BY archived, name COLLATE NOCASE`).map((r) => load(db, r.id));
export const getSpace = (id: number, db = getDb()) => load(db, id);

export function createSpace(input: { name: string; members?: string[]; color?: string | null; note?: string }, db = getDb()): Space {
  const name = input.name.trim().slice(0, 100);
  if (!name) throw new RepoError("invalid", "Give the space a name.");
  const id = db.transaction(() => {
    const { id } = db.prepare(`INSERT INTO space (uid, name, color, note, created_at, updated_at) VALUES (?,?,?,?,?,?) RETURNING id`).get(newUid(), name, input.color ?? null, input.note ?? "", now(), now()) as { id: number };
    setMembers(id, input.members ?? [], db);
    audit(db, "create_space", "space", id, { name });
    return id;
  })();
  return load(db, id);
}
/** Members are people from your "watched with" list (created if new, never merged with others). */
export function setMembers(spaceId: number, names: string[], db = getDb()) {
  db.prepare(`DELETE FROM space_member WHERE space_id = ?`).run(spaceId);
  for (const n of names.map((x) => x.trim()).filter(Boolean)) {
    db.prepare(`INSERT OR IGNORE INTO person (name, created_at) VALUES (?, ?)`).run(n.slice(0, 80), now());
    const p = one<{ id: number }>(db, `SELECT id FROM person WHERE name = ? COLLATE NOCASE`, n)!;
    db.prepare(`INSERT OR IGNORE INTO space_member (space_id, person_id) VALUES (?, ?)`).run(spaceId, p.id);
  }
}
export function updateSpace(id: number, patch: { name?: string; color?: string | null; note?: string; archived?: boolean; members?: string[] }, db = getDb()): Space {
  load(db, id);
  db.transaction(() => {
    if (patch.name !== undefined) db.prepare(`UPDATE space SET name = ? WHERE id = ?`).run(patch.name.trim().slice(0, 100) || "Space", id);
    if (patch.color !== undefined) db.prepare(`UPDATE space SET color = ? WHERE id = ?`).run(patch.color, id);
    if (patch.note !== undefined) db.prepare(`UPDATE space SET note = ? WHERE id = ?`).run(patch.note, id);
    if (patch.archived !== undefined) db.prepare(`UPDATE space SET archived = ? WHERE id = ?`).run(patch.archived ? 1 : 0, id);
    if (patch.members) setMembers(id, patch.members, db);
    db.prepare(`UPDATE space SET updated_at = ? WHERE id = ?`).run(now(), id);
  })();
  return load(db, id);
}
/** Deleting a space removes only the shared records; your personal progress is untouched. */
export function deleteSpace(id: number, db = getDb()) {
  const r = deleteUndoable(db, "space", { id }, "shared space");
  audit(db, "delete_space", "space", id, null);
  return r;
}
/** Remove a title from a shared space; Undo returns it to its list and position. */
export function removeSpaceItem(spaceId: number, mediaId: number, db = getDb()) {
  load(db, spaceId);
  return deleteUndoable(db, "space_item", { space_id: spaceId, media_id: mediaId }, "shared-space title");
}
export function setSpaceItem(spaceId: number, mediaId: number, list: SpaceItem["list"] | null, db = getDb()): Space {
  load(db, spaceId);
  mediaRef(db, mediaId);
  if (list == null) db.prepare(`DELETE FROM space_item WHERE space_id = ? AND media_id = ?`).run(spaceId, mediaId);
  else {
    const pos = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), -1) + 1 n FROM space_item WHERE space_id = ? AND list = ?`, spaceId, list)!.n);
    db.prepare(`INSERT INTO space_item (space_id, media_id, list, position, added_at) VALUES (?,?,?,?,?) ON CONFLICT(space_id, media_id) DO UPDATE SET list = excluded.list, position = excluded.position`).run(spaceId, mediaId, list, pos, now());
  }
  return load(db, spaceId);
}

/**
 * Mark episodes watched together. Optionally also mark them watched on your own progress
 * (default: yes, because you did watch them). Returns what changed so it can be undone exactly.
 */
export function markSharedEpisodes(spaceId: number, episodeIds: number[], watched: boolean, opts: { alsoPersonal?: boolean } = {}, db = getDb()) {
  load(db, spaceId);
  const before = { shared: [] as { id: number; at: string | null; had: boolean }[], personal: [] as { id: number; state: string | null; at: string | null }[] };
  db.transaction(() => {
    for (const id of episodeIds) {
      const cur = one<{ marked_at: string | null }>(db, `SELECT marked_at FROM shared_episode WHERE space_id = ? AND episode_id = ?`, spaceId, id);
      before.shared.push({ id, at: cur?.marked_at ?? null, had: Boolean(cur) });
      if (watched) db.prepare(`INSERT OR IGNORE INTO shared_episode (space_id, episode_id, marked_at) VALUES (?,?,?)`).run(spaceId, id, now());
      else db.prepare(`DELETE FROM shared_episode WHERE space_id = ? AND episode_id = ?`).run(spaceId, id);
      if (watched && opts.alsoPersonal !== false) {
        const a = one<{ state: string | null; watched_at: string | null }>(db, `SELECT state, watched_at FROM episode_assessment WHERE episode_id = ?`, id);
        before.personal.push({ id, state: a?.state ?? null, at: a?.watched_at ?? null });
        if (a?.state !== "watched")
          db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?) ON CONFLICT(episode_id) DO UPDATE SET state = 'watched', watched_at = COALESCE(episode_assessment.watched_at, excluded.watched_at), updated_at = excluded.updated_at`).run(id, now(), now());
      }
    }
    audit(db, "mark_shared_episodes", "space", spaceId, { count: episodeIds.length, watched });
  })();
  return before;
}
/** Exact undo of markSharedEpisodes: puts shared marks and personal episode states back as they were. */
export function restoreSharedEpisodes(spaceId: number, before: ReturnType<typeof markSharedEpisodes>, db = getDb()) {
  load(db, spaceId);
  db.transaction(() => {
    for (const s of before.shared) {
      if (s.had) db.prepare(`INSERT INTO shared_episode (space_id, episode_id, marked_at) VALUES (?,?,?) ON CONFLICT(space_id, episode_id) DO UPDATE SET marked_at = excluded.marked_at`).run(spaceId, s.id, s.at);
      else db.prepare(`DELETE FROM shared_episode WHERE space_id = ? AND episode_id = ?`).run(spaceId, s.id);
    }
    for (const p of before.personal) {
      if (p.state === "watched") continue; // it was already watched; nothing was changed
      if (p.state == null) db.prepare(`DELETE FROM episode_assessment WHERE episode_id = ?`).run(p.id);
      else db.prepare(`UPDATE episode_assessment SET state = ?, watched_at = ?, updated_at = ? WHERE episode_id = ?`).run(p.state, p.at, now(), p.id);
    }
    audit(db, "restore_shared_episodes", "space", spaceId, { count: before.shared.length });
  })();
}
/** The next thing to do together for a title: the first episode (or chapter/issue) not yet marked in this space. */
export function nextShared(spaceId: number, mediaId: number, db = getDb()): { kind: "episode" | "unit"; id: number; label: string } | null {
  const e = one<{ id: number; number: number; title: string | null; label: string }>(
    db,
    `SELECT e.id, e.number, e.title, s.label FROM segment s JOIN episode e ON e.segment_id = s.id WHERE s.media_id = ? AND e.id NOT IN (SELECT episode_id FROM shared_episode WHERE space_id = ?) ORDER BY s.position, e.number LIMIT 1`,
    mediaId, spaceId,
  );
  if (e) return { kind: "episode", id: e.id, label: `${e.label} · E${e.number}${e.title ? ` · ${e.title}` : ""}` };
  const u = one<{ id: number; kind: string; label: string | null; number: string | null }>(
    db,
    `SELECT id, kind, title label, number FROM reading_unit WHERE media_id = ? AND kind IN ('chapter','issue','part','volume') AND id NOT IN (SELECT unit_id FROM shared_unit WHERE space_id = ?) ORDER BY CASE WHEN kind IN ('chapter','issue') THEN 0 ELSE 1 END, sort_key LIMIT 1`,
    mediaId, spaceId,
  );
  if (u) return { kind: "unit", id: u.id, label: u.label || `${u.kind[0].toUpperCase()}${u.kind.slice(1)} ${u.number ?? ""}`.trim() };
  return null;
}
export function markSharedUnits(spaceId: number, unitIds: number[], read: boolean, db = getDb()) {
  load(db, spaceId);
  db.transaction(() => {
    for (const id of unitIds) {
      if (read) db.prepare(`INSERT OR IGNORE INTO shared_unit (space_id, unit_id, marked_at) VALUES (?,?,?)`).run(spaceId, id, now());
      else db.prepare(`DELETE FROM shared_unit WHERE space_id = ? AND unit_id = ?`).run(spaceId, id);
    }
  })();
}
export const sharedEpisodeIds = (spaceId: number, mediaId: number, db = getDb()) =>
  new Set(all<{ episode_id: number }>(db, `SELECT se.episode_id FROM shared_episode se JOIN episode e ON e.id = se.episode_id JOIN segment s ON s.id = e.segment_id WHERE se.space_id = ? AND s.media_id = ?`, spaceId, mediaId).map((r) => r.episode_id));

/** A rating the space gives together (or by one member), separate from your own. */
export function setSharedRating(spaceId: number, mediaId: number, rating: number | null, rater = "together", note = "", db = getDb()) {
  load(db, spaceId);
  if (rating == null) db.prepare(`DELETE FROM shared_rating WHERE space_id = ? AND media_id = ? AND rater = ?`).run(spaceId, mediaId, rater);
  else db.prepare(`INSERT INTO shared_rating (space_id, media_id, rater, rating, note, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(space_id, media_id, rater) DO UPDATE SET rating = excluded.rating, note = excluded.note, updated_at = excluded.updated_at`).run(spaceId, mediaId, rater.slice(0, 80), halfStar(rating), note, now());
}

/**
 * Explicit, per-title import of old "watched together" marks: episodes you watched where the
 * episode's company is "together" (or the title's watched-with includes a member) become shared
 * marks. Only when you ask, only for that title, and it reports exactly what it would add first.
 */
export function previewCompanionImport(spaceId: number, mediaId: number, db = getDb()) {
  const s = load(db, spaceId);
  const memberIds = s.members.map((m) => m.id);
  const titleWith = memberIds.length ? Boolean(one(db, `SELECT 1 FROM media_person WHERE media_id = ? AND person_id IN (SELECT value FROM json_each(?))`, mediaId, JSON.stringify(memberIds))) : false;
  const usuallyAlone = one<{ w: string | null }>(db, `SELECT watch_default w FROM media WHERE id = ?`, mediaId)?.w === "alone";
  const rows = all<{ id: number; solo: number }>(
    db,
    `SELECT e.id, a.solo FROM segment s JOIN episode e ON e.segment_id = s.id JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = ? AND a.state = 'watched' AND e.id NOT IN (SELECT episode_id FROM shared_episode WHERE space_id = ?)`,
    mediaId, spaceId,
  );
  // episode_assessment.solo: 2 = marked "together"; 0 = follows the title (watched with a member,
  // unless the title is usually watched alone); 1 = on your own (never imported).
  const explicit = rows.filter((r) => r.solo === 2);
  const inherited = rows.filter((r) => r.solo === 0 && titleWith && !usuallyAlone);
  return { episodeIds: [...explicit, ...inherited].map((r) => r.id), explicitTogether: explicit.length, inherited: inherited.length };
}
export function applyCompanionImport(spaceId: number, mediaId: number, db = getDb()) {
  const p = previewCompanionImport(spaceId, mediaId, db);
  db.transaction(() => {
    const ins = db.prepare(`INSERT OR IGNORE INTO shared_episode (space_id, episode_id, marked_at) SELECT ?, e.id, a.watched_at FROM episode e LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE e.id = ?`);
    for (const id of p.episodeIds) ins.run(spaceId, id); // keeps the original watched time, invents none
    audit(db, "import_companion", "space", spaceId, { mediaId, count: p.episodeIds.length });
  })();
  return p;
}
