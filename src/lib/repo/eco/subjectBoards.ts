import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, now, one } from "./util";

/**
 * Boards that rank things other than titles: characters, seasons, episodes, arcs, chapters or
 * issues, franchises and playthroughs. Entries point at the thing by id; if it's deleted the
 * entry is dropped from the view (and from the board on the next save), never guessed.
 * Head-to-head comparison is reserved for Sprint 03.
 */
export const SUBJECTS = ["character", "segment", "episode", "arc", "franchise", "unit", "run"] as const;
export type Subject = (typeof SUBJECTS)[number];
export const SUBJECT_LABEL: Record<Subject, string> = { character: "Characters", segment: "Seasons", episode: "Episodes", arc: "Arcs", franchise: "Franchises", unit: "Chapters & issues", run: "Playthroughs" };
export const TIERS = ["S", "A", "B", "C", "D", "F"] as const;

export interface SubjectEntry {
  entityId: number;
  tier: string | null;
  position: number;
  label: string;
  sub: string | null;
  imageUrl: string | null;
  mediaId: number | null;
}
const RESOLVE: Record<Subject, string> = {
  character: `SELECT c.id, c.name AS label, (SELECT GROUP_CONCAT(m.title, ', ') FROM character_role cr JOIN media m ON m.id = cr.media_id WHERE cr.character_id = c.id) AS sub, c.image_url AS img, (SELECT media_id FROM character_role WHERE character_id = c.id LIMIT 1) AS mid FROM character c WHERE c.id IN (SELECT value FROM json_each(?))`,
  segment: `SELECT s.id, m.title || ' · ' || s.label AS label, m.type AS sub, m.poster_url AS img, m.id AS mid FROM segment s JOIN media m ON m.id = s.media_id WHERE s.id IN (SELECT value FROM json_each(?))`,
  episode: `SELECT e.id, COALESCE(e.title, 'Episode ' || e.number) AS label, m.title || ' · ' || s.label AS sub, m.poster_url AS img, m.id AS mid FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE e.id IN (SELECT value FROM json_each(?))`,
  arc: `SELECT a.id, a.name AS label, m.title AS sub, m.poster_url AS img, m.id AS mid FROM arc a JOIN media m ON m.id = a.media_id WHERE a.id IN (SELECT value FROM json_each(?))`,
  franchise: `SELECT f.id, f.name AS label, f.kind AS sub, f.poster_url AS img, NULL AS mid FROM franchise f WHERE f.id IN (SELECT value FROM json_each(?))`,
  unit: `SELECT u.id, m.title || ' ' || u.kind || ' ' || u.number AS label, u.title AS sub, COALESCE(u.cover_url, m.poster_url) AS img, m.id AS mid FROM reading_unit u JOIN media m ON m.id = u.media_id WHERE u.id IN (SELECT value FROM json_each(?))`,
  run: `SELECT r.id, m.title || ' #' || r.number AS label, r.outcome AS sub, m.poster_url AS img, m.id AS mid FROM run r JOIN media m ON m.id = r.media_id WHERE r.id IN (SELECT value FROM json_each(?))`,
};

export function resolveEntities(subject: Subject, ids: number[], db = getDb()) {
  const rows = all<{ id: number; label: string; sub: string | null; img: string | null; mid: number | null }>(db, RESOLVE[subject], JSON.stringify(ids));
  return new Map(rows.map((r) => [r.id, r]));
}

export function createSubjectBoard(name: string, subject: Subject, mode: "top" | "tiers" = "tiers", db = getDb()): number {
  if (!SUBJECTS.includes(subject)) throw new RepoError("invalid", "Unknown board subject.");
  const n = name.trim().slice(0, 100) || SUBJECT_LABEL[subject];
  const { id } = db.prepare(`INSERT INTO ranking_board (name, source, mode, subject, created_at, updated_at) VALUES (?, 'any', ?, ?, ?, ?) RETURNING id`).get(n, mode, subject, now(), now()) as { id: number };
  audit(db, "create_board", "ranking_board", id, { subject });
  return id;
}
export function getSubjectBoard(id: number, db = getDb()) {
  const b = one<{ id: number; name: string; mode: "top" | "tiers"; subject: string }>(db, `SELECT id, name, mode, subject FROM ranking_board WHERE id = ?`, id);
  if (!b || b.subject === "media") throw new RepoError("not_found", "That board no longer exists.");
  const subject = b.subject as Subject;
  const rows = all<{ entity_id: number; tier: string | null; position: number }>(db, `SELECT entity_id, tier, position FROM board_entry WHERE board_id = ? AND entity = ? ORDER BY position`, id, subject);
  const info = resolveEntities(subject, rows.map((r) => r.entity_id), db);
  const entries: SubjectEntry[] = rows.filter((r) => info.has(r.entity_id)).map((r) => {
    const i = info.get(r.entity_id)!;
    return { entityId: r.entity_id, tier: r.tier, position: r.position, label: i.label, sub: i.sub, imageUrl: i.img, mediaId: i.mid };
  });
  return { ...b, subject, entries };
}
export const listSubjectBoards = (db = getDb()) =>
  all<{ id: number; name: string; mode: string; subject: Subject; count: number }>(db, `SELECT b.id, b.name, b.mode, b.subject, (SELECT COUNT(*) FROM board_entry e WHERE e.board_id = b.id) AS count FROM ranking_board b WHERE b.subject <> 'media' ORDER BY b.updated_at DESC`);

/** Replace a board's contents: `entries` in order, each with an optional tier. Returns the old ones (undo). */
export function setSubjectEntries(id: number, entries: { entityId: number; tier?: string | null }[], db = getDb()) {
  const b = getSubjectBoard(id, db);
  for (const e of entries) if (e.tier != null && !(TIERS as readonly string[]).includes(e.tier)) throw new RepoError("invalid", "Tiers are S, A, B, C, D and F.");
  const exists = resolveEntities(b.subject, entries.map((e) => e.entityId), db);
  db.transaction(() => {
    db.prepare(`DELETE FROM board_entry WHERE board_id = ?`).run(id);
    const ins = db.prepare(`INSERT OR IGNORE INTO board_entry (board_id, entity, entity_id, tier, position, added_at) VALUES (?,?,?,?,?,?)`);
    entries.filter((e) => exists.has(e.entityId)).forEach((e, i) => ins.run(id, b.subject, e.entityId, e.tier ?? null, i, now()));
    db.prepare(`UPDATE ranking_board SET updated_at = ? WHERE id = ?`).run(now(), id);
  })();
  return b.entries.map((e) => ({ entityId: e.entityId, tier: e.tier }));
}
/** Candidates to add to a subject board (things you've rated or favourited come first). */
export function subjectCandidates(subject: Subject, q = "", db = getDb()) {
  const like = `%${q}%`;
  const sql: Record<Subject, string> = {
    character: `SELECT id FROM character WHERE name LIKE ? ORDER BY favorite DESC, rating DESC LIMIT 60`,
    segment: `SELECT s.id FROM segment s JOIN media m ON m.id = s.media_id WHERE (m.title || ' ' || s.label) LIKE ? ORDER BY m.title, s.position LIMIT 60`,
    episode: `SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id JOIN episode_assessment a ON a.episode_id = e.id WHERE a.rating IS NOT NULL AND (m.title || ' ' || COALESCE(e.title, '')) LIKE ? ORDER BY a.rating DESC LIMIT 60`,
    arc: `SELECT a.id FROM arc a JOIN media m ON m.id = a.media_id WHERE (m.title || ' ' || a.name) LIKE ? LIMIT 60`,
    franchise: `SELECT id FROM franchise WHERE name LIKE ? LIMIT 60`,
    unit: `SELECT u.id FROM reading_unit u JOIN media m ON m.id = u.media_id LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE (m.title || ' ' || u.number) LIKE ? ORDER BY k.rating IS NULL, k.rating DESC LIMIT 60`,
    run: `SELECT r.id FROM run r JOIN media m ON m.id = r.media_id WHERE m.title LIKE ? LIMIT 60`,
  };
  const ids = all<{ id: number }>(db, sql[subject], like).map((r) => r.id);
  const info = resolveEntities(subject, ids, db);
  return ids.filter((i) => info.has(i)).map((i) => ({ entityId: i, label: info.get(i)!.label, sub: info.get(i)!.sub, imageUrl: info.get(i)!.img }));
}
