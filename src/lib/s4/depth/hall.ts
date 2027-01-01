import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, day, newUid, now, one } from "../../repo/eco/util";
import type { SubjectCard, SubjectKind } from "../contracts";
import { characterVisibility, resolveSubjectMap, resolveSubjects } from "./reveal";

/**
 * Hall of Fame: your hand-picked all-time favourites. Suggestions (from your ratings and
 * favourites) are shown separately and NEVER replace or reorder a pick.
 */
export type HallSubject = SubjectKind;
export const HALL_SUBJECTS: SubjectKind[] = ["media", "character", "franchise", "moment", "episode", "story_part", "arc", "segment", "unit", "lore", "game_item", "theme_song"];
export const DEFAULT_CATEGORIES = ["All-time favourites", "Films", "Series", "Anime", "Games", "Books", "Manga & comics", "Characters", "Moments", "Franchises"];

export interface HallEntry {
  id: number;
  category: string;
  position: number;
  note: string;
  inductedOn: string | null;
  card: SubjectCard;
}
export function listHall(db: DB = getDb(), opts: { reveal?: boolean } = {}): { categories: { name: string; entries: HallEntry[] }[] } {
  const rows = all<Record<string, unknown>>(db, `SELECT * FROM hall_of_fame ORDER BY category COLLATE NOCASE, position, id`);
  const byKey = resolveSubjectMap(rows.map((r) => ({ subject: r.subject as SubjectKind, id: Number(r.subject_id) })), db, opts);
  const cats = new Map<string, HallEntry[]>();
  for (const r of rows) {
    const card = byKey.get(`${r.subject}:${r.subject_id}`);
    if (!card) continue; // the subject was deleted: the pick stays stored (and backed up) but can't be shown
    // A withheld pick keeps only its place: your note could name what's hidden.
    const e = { id: Number(r.id), category: String(r.category), position: Number(r.position), note: card.withheld ? "" : String(r.note ?? ""), inductedOn: (r.inducted_on as string) ?? null, card };
    cats.set(e.category, [...(cats.get(e.category) ?? []), e]);
  }
  return { categories: [...cats].map(([name, entries]) => ({ name, entries })) };
}

export function induct(i: { category: string; subject: SubjectKind; subjectId: number; note?: string; inductedOn?: string | null }, db: DB = getDb()) {
  const category = i.category.trim().slice(0, 80);
  if (!category) throw new RepoError("invalid", "Pick a category.");
  if (!HALL_SUBJECTS.includes(i.subject)) throw new RepoError("invalid", "That can't go in the Hall of Fame.");
  if (!resolveSubjects([{ subject: i.subject, id: i.subjectId }], db, { reveal: true }).length) throw new RepoError("not_found", "That no longer exists.");
  const pos = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), -1) + 1 n FROM hall_of_fame WHERE category = ?`, category)!.n);
  const r = db.prepare(`INSERT OR IGNORE INTO hall_of_fame (uid, category, subject, subject_id, position, note, inducted_on, created_at) VALUES (?,?,?,?,?,?,?,?) RETURNING id`).get(
    newUid(), category, i.subject, i.subjectId, pos, (i.note ?? "").slice(0, 2000), day(i.inductedOn ?? null, "induction date"), now(),
  ) as { id: number } | undefined;
  if (!r) throw new RepoError("conflict", "It's already in that category.");
  audit(db, "hall_induct", i.subject, i.subjectId, { category });
  return { id: r.id };
}
export function updateHallEntry(id: number, patch: { note?: string; inductedOn?: string | null; category?: string }, db: DB = getDb()) {
  const before = one<Record<string, unknown>>(db, `SELECT * FROM hall_of_fame WHERE id = ?`, id);
  if (!before) throw new RepoError("not_found", "That pick no longer exists.");
  const next = { note: patch.note ?? String(before.note), inducted: patch.inductedOn !== undefined ? day(patch.inductedOn, "induction date") : (before.inducted_on as string | null), category: patch.category?.trim().slice(0, 80) || String(before.category) };
  try {
    db.prepare(`UPDATE hall_of_fame SET note = ?, inducted_on = ?, category = ? WHERE id = ?`).run(next.note.slice(0, 2000), next.inducted, next.category, id);
  } catch {
    throw new RepoError("conflict", "It's already in that category.");
  }
  return { before: { note: String(before.note), inductedOn: (before.inducted_on as string) ?? null, category: String(before.category) } };
}
/** Reorder one category exactly as given (ids not listed keep their relative order after). */
export function reorderHall(category: string, ids: number[], db: DB = getDb()) {
  const cur = all<{ id: number; position: number }>(db, `SELECT id, position FROM hall_of_fame WHERE category = ? ORDER BY position, id`, category);
  const known = new Set(cur.map((c) => c.id));
  const order = [...ids.filter((x) => known.has(x)), ...cur.map((c) => c.id).filter((x) => !ids.includes(x))];
  db.transaction(() => order.forEach((id, i) => db.prepare(`UPDATE hall_of_fame SET position = ? WHERE id = ?`).run(i, id)))();
  return { before: cur.map((c) => c.id) };
}
export const removeFromHall = (id: number, db: DB = getDb()) => deleteUndoable(db, "hall_of_fame", { id }, "Hall of Fame pick");

/**
 * Suggestions grounded in your records: 5★ titles, favourited characters, favourite moments —
 * that aren't in the Hall yet. Shown apart from your picks, labelled as suggestions.
 */
export function hallSuggestions(db: DB = getDb(), limit = 12): { reason: string; card: SubjectCard }[] {
  const inHall = new Set(all<{ k: string }>(db, `SELECT subject || ':' || subject_id AS k FROM hall_of_fame`).map((r) => r.k));
  const out: { reason: string; subject: SubjectKind; id: number }[] = [];
  for (const r of all<{ id: number; rating: number }>(db, `SELECT m.id, r.rating FROM media m JOIN review r ON r.media_id = m.id WHERE r.rating >= 4.5 ORDER BY r.rating DESC, r.updated_at DESC LIMIT 40`))
    out.push({ reason: `You rated it ${r.rating}★`, subject: "media", id: r.id });
  const favChars = all<{ id: number; rating: number | null }>(db, `SELECT id, rating FROM character WHERE favorite = 1 OR rating >= 4.5 ORDER BY rating DESC LIMIT 20`);
  const vis = characterVisibility(favChars.map((c) => c.id), db);
  for (const c of favChars) if (vis.get(c.id)?.visible) out.push({ reason: c.rating ? `Character you rated ${c.rating}★` : "Favourite character", subject: "character", id: c.id });
  for (const m of all<{ id: number }>(db, `SELECT id FROM moment WHERE favorite = 1 OR rating >= 4.5 ORDER BY rating DESC LIMIT 10`)) out.push({ reason: "Favourite moment", subject: "moment", id: m.id });
  const picks = out.filter((o) => !inHall.has(`${o.subject}:${o.id}`)).slice(0, limit * 2);
  const cards = resolveSubjects(picks.map((p) => ({ subject: p.subject, id: p.id })), db);
  return picks.flatMap((p) => {
    const card = cards.find((c) => c.subject === p.subject && c.id === p.id);
    return card && !card.withheld ? [{ reason: p.reason, card }] : [];
  }).slice(0, limit);
}
