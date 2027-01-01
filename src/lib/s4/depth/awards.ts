import crypto from "node:crypto";
import { recordHistory } from "../../s5/history/record";
import { getDb, type DB } from "../../db";
import type { MediaType } from "../../domain/types";
import { RepoError } from "../../errors";
import { fit, toRating, type Match, type Result } from "../../intel/arena/math";
import { audit } from "../../repo/audit";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, day, newUid, now, one } from "../../repo/eco/util";
import type { SubjectCard, SubjectKind } from "../contracts";
import { characterVisibility, resolveSubjectMap, resolveSubjects } from "./reveal";

/**
 * Specular Awards: your own annual (or custom-period) ceremonies.
 *
 *  - Nominations are YOURS. Suggestions come only from records inside the ceremony's period
 *    (watched, played, read, finished or logged then) and are labelled as suggestions.
 *  - Winners are only ever chosen by you. Nothing here picks a winner automatically — votes
 *    produce a ranking to help you decide, never a winner.
 *  - Finalizing archives the ceremony permanently (read-only); reopening needs an explicit confirm.
 *  - Votes are pairwise choices stored with the Arena's matches under scope
 *    "award:<ceremony uid>:<category name>" and are kept OUT of your Arena rankings.
 */

export type AwardSubject = "media" | "character" | "moment" | "franchise" | "theme_song" | "episode" | "story_part";
export const AWARD_SUBJECTS: AwardSubject[] = ["media", "character", "moment", "franchise", "theme_song", "episode", "story_part"];
export const DEFAULT_CATEGORIES: { name: string; subject: AwardSubject; kinds: MediaType[] }[] = [
  { name: "Movie of the Year", subject: "media", kinds: ["movie"] },
  { name: "Series of the Year", subject: "media", kinds: ["tv"] },
  { name: "Anime of the Year", subject: "media", kinds: ["anime"] },
  { name: "Game of the Year", subject: "media", kinds: ["game"] },
  { name: "Book of the Year", subject: "media", kinds: ["book"] },
  { name: "Manga & Comic of the Year", subject: "media", kinds: ["manga", "comic"] },
  { name: "Best Character", subject: "character", kinds: [] },
  { name: "Best Villain", subject: "character", kinds: [] },
  { name: "Best Story", subject: "media", kinds: [] },
  { name: "Best Fight", subject: "moment", kinds: [] },
  { name: "Best Worldbuilding", subject: "media", kinds: [] },
  { name: "Best Soundtrack", subject: "media", kinds: [] },
  { name: "Biggest Surprise", subject: "media", kinds: [] },
  { name: "Most Disappointing", subject: "media", kinds: [] },
  { name: "Best Ending", subject: "media", kinds: [] },
  { name: "Favourite Franchise", subject: "franchise", kinds: [] },
];
export type NomineeStatus = "nominee" | "shortlist" | "winner" | "honorable";

const parseKinds = (s: unknown): MediaType[] => {
  try {
    return JSON.parse(String(s ?? "[]"));
  } catch {
    return [];
  }
};

// ---- ceremonies --------------------------------------------------------------------------------

export interface CeremonySummary {
  id: number;
  uid: string;
  name: string;
  year: number | null;
  fromDay: string;
  toDay: string;
  status: "draft" | "final";
  finalizedAt: string | null;
  categories: number;
  winners: number;
}
export function listCeremonies(db: DB = getDb()): CeremonySummary[] {
  return all<Record<string, unknown>>(
    db,
    `SELECT c.*, (SELECT COUNT(*) FROM award_category k WHERE k.ceremony_id = c.id) AS cats,
            (SELECT COUNT(*) FROM award_nominee n JOIN award_category k ON k.id = n.category_id WHERE k.ceremony_id = c.id AND n.status = 'winner') AS wins
       FROM award_ceremony c ORDER BY COALESCE(c.to_day, c.year || '-12-31') DESC, c.id DESC`,
  ).map((r) => ({
    id: Number(r.id), uid: String(r.uid), name: String(r.name), year: (r.year as number) ?? null, fromDay: String(r.from_day ?? `${r.year}-01-01`), toDay: String(r.to_day ?? `${r.year}-12-31`),
    status: r.status as "draft" | "final", finalizedAt: (r.finalized_at as string) ?? null, categories: Number(r.cats), winners: Number(r.wins),
  }));
}

export function createCeremony(i: { name?: string; year?: number; fromDay?: string; toDay?: string; withDefaults?: boolean }, db: DB = getDb()) {
  let from = day(i.fromDay ?? null, "start date");
  let to = day(i.toDay ?? null, "end date");
  const year = i.year ?? null;
  if (year != null) {
    if (!(year >= 1900 && year <= 2200)) throw new RepoError("invalid", "Pick a real year.");
    from ??= `${year}-01-01`;
    to ??= `${year}-12-31`;
  }
  if (!from || !to) throw new RepoError("invalid", "Give a year, or a start and end date.");
  if (from > to) throw new RepoError("invalid", "The period ends before it starts.");
  const name = (i.name?.trim() || (year != null ? `Specular Awards ${year}` : `Specular Awards ${from} – ${to}`)).slice(0, 120);
  return db.transaction(() => {
    const r = db.prepare(`INSERT INTO award_ceremony (uid, name, year, from_day, to_day, status, created_at, updated_at) VALUES (?,?,?,?,?,'draft',?,?) RETURNING id`).get(newUid(), name, year, from, to, now(), now()) as { id: number };
    if (i.withDefaults !== false) DEFAULT_CATEGORIES.forEach((c, k) => db.prepare(`INSERT INTO award_category (ceremony_id, name, subject, kinds, position) VALUES (?,?,?,?,?)`).run(r.id, c.name, c.subject, JSON.stringify(c.kinds), k));
    audit(db, "awards_create", "award_ceremony", r.id, { name });
    return { id: r.id };
  })();
}

function ceremonyRow(db: DB, id: number) {
  const c = one<Record<string, unknown>>(db, `SELECT * FROM award_ceremony WHERE id = ?`, id);
  if (!c) throw new RepoError("not_found", "That ceremony no longer exists.");
  return c;
}
function assertDraft(db: DB, ceremonyId: number) {
  const c = ceremonyRow(db, ceremonyId);
  if (c.status === "final") throw new RepoError("conflict", "This ceremony is final and archived. Reopen it first if you really want to change it.");
  return c;
}
function categoryRow(db: DB, id: number) {
  const k = one<Record<string, unknown>>(db, `SELECT k.*, c.uid AS cuid FROM award_category k JOIN award_ceremony c ON c.id = k.ceremony_id WHERE k.id = ?`, id);
  if (!k) throw new RepoError("not_found", "That category no longer exists.");
  return k;
}
const voteScope = (k: Record<string, unknown>) => `award:${k.cuid}:${k.name}`;

export function updateCeremony(id: number, patch: { name?: string; note?: string; fromDay?: string; toDay?: string }, db: DB = getDb()) {
  const c = assertDraft(db, id);
  const from = patch.fromDay !== undefined ? day(patch.fromDay, "start date") : (c.from_day as string);
  const to = patch.toDay !== undefined ? day(patch.toDay, "end date") : (c.to_day as string);
  if (from && to && from > to) throw new RepoError("invalid", "The period ends before it starts.");
  db.prepare(`UPDATE award_ceremony SET name = ?, note = ?, from_day = ?, to_day = ?, updated_at = ? WHERE id = ?`).run((patch.name?.trim() || String(c.name)).slice(0, 120), (patch.note ?? String(c.note ?? "")).slice(0, 4000), from, to, now(), id);
  return { before: { name: c.name, note: c.note, fromDay: c.from_day, toDay: c.to_day } };
}

/** Archive permanently. Categories without a winner stay "no winner chosen" — never auto-filled. */
export function finalizeCeremony(id: number, db: DB = getDb()) {
  assertDraft(db, id);
  db.prepare(`UPDATE award_ceremony SET status = 'final', finalized_at = ?, updated_at = ? WHERE id = ?`).run(now(), now(), id);
  recordHistory({ kind: "award_finalized", subject: "award", subjectId: id }, db);
  audit(db, "awards_finalize", "award_ceremony", id, null);
  return { ok: true };
}
export function reopenCeremony(id: number, confirm: boolean, db: DB = getDb()) {
  const c = ceremonyRow(db, id);
  if (c.status !== "final") return { ok: true };
  if (!confirm) throw new RepoError("needs_confirmation", "This ceremony is archived. Reopening lets you change its results. Confirm to reopen.");
  db.prepare(`UPDATE award_ceremony SET status = 'draft', updated_at = ? WHERE id = ?`).run(now(), id);
  audit(db, "awards_reopen", "award_ceremony", id, { finalizedAt: c.finalized_at });
  return { ok: true };
}
export function deleteCeremony(id: number, db: DB = getDb()) {
  assertDraft(db, id);
  return deleteUndoable(db, "award_ceremony", { id }, "awards ceremony");
}

// ---- categories --------------------------------------------------------------------------------

export function addCategory(ceremonyId: number, c: { name: string; subject: AwardSubject; kinds?: MediaType[]; note?: string }, db: DB = getDb()) {
  assertDraft(db, ceremonyId);
  const name = c.name.trim().slice(0, 80);
  if (!name) throw new RepoError("invalid", "Name the category.");
  if (one(db, `SELECT 1 FROM award_category WHERE ceremony_id = ? AND name = ?`, ceremonyId, name)) throw new RepoError("conflict", "There's already a category with that name.");
  const pos = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), -1) + 1 n FROM award_category WHERE ceremony_id = ?`, ceremonyId)!.n);
  const r = db.prepare(`INSERT INTO award_category (ceremony_id, name, subject, kinds, position, note) VALUES (?,?,?,?,?,?) RETURNING id`).get(ceremonyId, name, c.subject, JSON.stringify(c.kinds ?? []), pos, (c.note ?? "").slice(0, 2000)) as { id: number };
  return { id: r.id };
}
export function renameCategory(id: number, name: string, db: DB = getDb()) {
  const k = categoryRow(db, id);
  assertDraft(db, Number(k.ceremony_id));
  const n = name.trim().slice(0, 80);
  if (!n) throw new RepoError("invalid", "Name the category.");
  if (one(db, `SELECT 1 FROM award_category WHERE ceremony_id = ? AND name = ? AND id <> ?`, k.ceremony_id, n, id)) throw new RepoError("conflict", "There's already a category with that name.");
  db.transaction(() => {
    db.prepare(`UPDATE award_category SET name = ? WHERE id = ?`).run(n, id);
    // Votes follow the category.
    db.prepare(`UPDATE arena_match SET scope = ? WHERE scope = ?`).run(voteScope({ ...k, name: n }), voteScope(k));
  })();
  return { before: String(k.name) };
}
export function removeCategory(id: number, db: DB = getDb()) {
  const k = categoryRow(db, id);
  assertDraft(db, Number(k.ceremony_id));
  return deleteUndoable(db, "award_category", { id }, "award category");
}

// ---- eligibility (grounded in records of the period) ---------------------------------------------

interface Eligible {
  subject: AwardSubject;
  id: number;
  reason: string;
  rating: number | null;
}
/** Titles you watched / played / read / finished within [from, to]. */
function eligibleMedia(db: DB, from: string, to: string, kinds: MediaType[]): Eligible[] {
  const kindSql = kinds.length ? ` AND m.type IN (SELECT value FROM json_each(@kinds))` : "";
  const rows = all<{ id: number; rating: number | null; why: string }>(
    db,
    `WITH hits(media_id, why) AS (
        SELECT media_id, 'watched' FROM watch_log WHERE substr(watched_on, 1, 10) BETWEEN @from AND @to
        UNION ALL SELECT media_id, 'finished' FROM review WHERE substr(watched_on, 1, 10) BETWEEN @from AND @to
        UNION ALL SELECT media_id, 'watched' FROM review WHERE substr(last_watched_at, 1, 10) BETWEEN @from AND @to
        UNION ALL SELECT s.media_id, 'episodes watched' FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id WHERE a.state = 'watched' AND substr(a.watched_at, 1, 10) BETWEEN @from AND @to
        UNION ALL SELECT u.media_id, 'read' FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id WHERE k.state = 'read' AND substr(k.read_at, 1, 10) BETWEEN @from AND @to
        UNION ALL SELECT media_id, 'played or read' FROM activity_session WHERE substr(started_at, 1, 10) BETWEEN @from AND @to
        UNION ALL SELECT media_id, 'finished a playthrough' FROM run WHERE substr(finished_on, 1, 10) BETWEEN @from AND @to
     )
     SELECT m.id, r.rating, (SELECT why FROM hits h2 WHERE h2.media_id = m.id LIMIT 1) AS why
       FROM media m LEFT JOIN review r ON r.media_id = m.id
      WHERE m.id IN (SELECT media_id FROM hits)${kindSql}
      ORDER BY r.rating IS NULL, r.rating DESC, m.title COLLATE NOCASE LIMIT 400`,
    { from, to, ...(kinds.length ? { kinds: JSON.stringify(kinds) } : {}) },
  );
  return rows.map((r) => ({ subject: "media" as const, id: r.id, reason: `You ${r.why} it in this period`, rating: r.rating }));
}

export function eligibleFor(categoryId: number, db: DB = getDb()): Eligible[] {
  const k = categoryRow(db, categoryId);
  const c = ceremonyRow(db, Number(k.ceremony_id));
  const from = String(c.from_day ?? `${c.year}-01-01`);
  const to = String(c.to_day ?? `${c.year}-12-31`);
  const kinds = parseKinds(k.kinds);
  const subject = k.subject as AwardSubject;
  const media = eligibleMedia(db, from, to, subject === "media" ? kinds : []);
  if (subject === "media") return media;
  const mids = JSON.stringify(media.map((m) => m.id));
  if (subject === "character") {
    const rows = all<{ id: number; rating: number | null; title: string }>(
      db,
      `SELECT DISTINCT c.id, c.rating, (SELECT m.title FROM character_role r2 JOIN media m ON m.id = r2.media_id WHERE r2.character_id = c.id AND r2.media_id IN (SELECT value FROM json_each(@mids)) LIMIT 1) AS title
         FROM character c JOIN character_role r ON r.character_id = c.id WHERE r.media_id IN (SELECT value FROM json_each(@mids)) ${k.name === "Best Villain" ? "AND r.role = 'antagonist'" : ""}
        ORDER BY c.rating IS NULL, c.rating DESC, c.name COLLATE NOCASE LIMIT 300`,
      { mids },
    );
    const vis = characterVisibility(rows.map((r) => r.id), db);
    return rows.filter((r) => vis.get(r.id)?.visible).map((r) => ({ subject, id: r.id, reason: `Appears in ${r.title}, which you experienced this period`, rating: r.rating }));
  }
  if (subject === "moment")
    return all<{ id: number; rating: number | null }>(db, `SELECT id, rating FROM moment WHERE media_id IN (SELECT value FROM json_each(@mids)) OR substr(created_at, 1, 10) BETWEEN @from AND @to ORDER BY favorite DESC, rating IS NULL, rating DESC LIMIT 300`, { mids, from, to }).map((r) => ({ subject, id: r.id, reason: "A moment you logged from this period", rating: r.rating }));
  if (subject === "franchise")
    return all<{ id: number; rating: number | null }>(db, `SELECT DISTINCT f.id, f.rating FROM franchise f JOIN franchise_member fm ON fm.franchise_id = f.id WHERE fm.media_id IN (SELECT value FROM json_each(@mids)) ORDER BY f.rating IS NULL, f.rating DESC LIMIT 200`, { mids }).map((r) => ({ subject, id: r.id, reason: "You experienced part of it this period", rating: r.rating }));
  if (subject === "theme_song")
    return all<{ id: number; rating: number | null }>(db, `SELECT id, rating FROM theme_song WHERE media_id IN (SELECT value FROM json_each(@mids)) ORDER BY rating IS NULL, rating DESC LIMIT 200`, { mids }).map((r) => ({ subject, id: r.id, reason: "From a title you experienced this period", rating: r.rating }));
  if (subject === "episode")
    return all<{ id: number; rating: number | null }>(db, `SELECT e.id, a.rating FROM episode_assessment a JOIN episode e ON e.id = a.episode_id WHERE a.state = 'watched' AND substr(a.watched_at, 1, 10) BETWEEN @from AND @to ORDER BY a.rating IS NULL, a.rating DESC LIMIT 300`, { from, to }).map((r) => ({ subject, id: r.id, reason: "You watched it this period", rating: r.rating }));
  if (subject === "story_part")
    return all<{ id: number }>(db, `SELECT id FROM story_part WHERE media_id IN (SELECT value FROM json_each(@mids)) ORDER BY position LIMIT 300`, { mids }).map((r) => ({ subject, id: r.id, reason: "From a title you experienced this period", rating: null }));
  return [];
}

// ---- nominees -----------------------------------------------------------------------------------

export function nominate(categoryId: number, subject: AwardSubject, subjectId: number, note = "", db: DB = getDb()) {
  const k = categoryRow(db, categoryId);
  assertDraft(db, Number(k.ceremony_id));
  if (subject !== k.subject) throw new RepoError("invalid", "That doesn't fit this category.");
  const card = resolveSubjects([{ subject, id: subjectId }], db)[0];
  if (!card) throw new RepoError("not_found", "That no longer exists.");
  if (card.withheld) throw new RepoError("invalid", "That's beyond where you've got to, so it can't be nominated yet.");
  const pos = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), -1) + 1 n FROM award_nominee WHERE category_id = ?`, categoryId)!.n);
  const r = db.prepare(`INSERT OR IGNORE INTO award_nominee (category_id, subject, subject_id, status, position, note, created_at) VALUES (?,?,?,'nominee',?,?,?) RETURNING id`).get(categoryId, subject, subjectId, pos, note.slice(0, 2000), now()) as { id: number } | undefined;
  if (!r) throw new RepoError("conflict", "Already nominated.");
  return { id: r.id };
}
/** Nominate the top suggestions in one go — only when you ask; you can remove any of them. */
export function nominateSuggestions(categoryId: number, count = 5, db: DB = getDb()) {
  const k = categoryRow(db, categoryId);
  assertDraft(db, Number(k.ceremony_id));
  const have = new Set(all<{ k: string }>(db, `SELECT subject || ':' || subject_id AS k FROM award_nominee WHERE category_id = ?`, categoryId).map((r) => r.k));
  const picks = eligibleFor(categoryId, db).filter((e) => !have.has(`${e.subject}:${e.id}`)).slice(0, Math.min(Math.max(count, 1), 10));
  const added = picks.map((p) => nominate(categoryId, p.subject, p.id, "", db).id);
  return { added };
}
function nomineeRow(db: DB, id: number) {
  const n = one<Record<string, unknown>>(db, `SELECT n.*, k.ceremony_id FROM award_nominee n JOIN award_category k ON k.id = n.category_id WHERE n.id = ?`, id);
  if (!n) throw new RepoError("not_found", "That nominee no longer exists.");
  return n;
}
/** Set a nominee's status. Choosing a winner demotes any previous winner to shortlist (one winner per category). */
export function setNomineeStatus(id: number, status: NomineeStatus, db: DB = getDb()) {
  const n = nomineeRow(db, id);
  assertDraft(db, Number(n.ceremony_id));
  const before = all<{ id: number; status: NomineeStatus }>(db, `SELECT id, status FROM award_nominee WHERE category_id = ?`, n.category_id);
  db.transaction(() => {
    if (status === "winner") db.prepare(`UPDATE award_nominee SET status = 'shortlist' WHERE category_id = ? AND status = 'winner' AND id <> ?`).run(n.category_id, id);
    db.prepare(`UPDATE award_nominee SET status = ? WHERE id = ?`).run(status, id);
  })();
  return { before };
}
export function restoreStatuses(before: { id: number; status: NomineeStatus }[], db: DB = getDb()) {
  if (!before.length) return { ok: true };
  const n = nomineeRow(db, before[0].id);
  assertDraft(db, Number(n.ceremony_id));
  db.transaction(() => before.forEach((b) => db.prepare(`UPDATE award_nominee SET status = ? WHERE id = ?`).run(b.status, b.id)))();
  return { ok: true };
}
export function setNomineeNote(id: number, note: string, db: DB = getDb()) {
  const n = nomineeRow(db, id);
  assertDraft(db, Number(n.ceremony_id));
  db.prepare(`UPDATE award_nominee SET note = ? WHERE id = ?`).run(note.slice(0, 2000), id);
  return { before: String(n.note ?? "") };
}
export function removeNominee(id: number, db: DB = getDb()) {
  const n = nomineeRow(db, id);
  assertDraft(db, Number(n.ceremony_id));
  return deleteUndoable(db, "award_nominee", { id }, "nominee");
}

// ---- voting ---------------------------------------------------------------------------------------

function votesOf(db: DB, k: Record<string, unknown>): (Match & { id: number })[] {
  return all<Record<string, unknown>>(db, `SELECT id, left_id, right_id, result FROM arena_match WHERE scope = ? AND subject = ? AND undone_at IS NULL ORDER BY id`, voteScope(k), k.subject).map((r) => ({
    id: Number(r.id), left: Number(r.left_id), right: Number(r.right_id), result: r.result as Result,
  }));
}
/** Record a pairwise choice between two nominees (by subject id). */
export function vote(categoryId: number, left: number, right: number, result: Result, db: DB = getDb()) {
  const k = categoryRow(db, categoryId);
  assertDraft(db, Number(k.ceremony_id));
  if (left === right) throw new RepoError("invalid", "Pick two different nominees.");
  const ids = new Set(all<{ subject_id: number }>(db, `SELECT subject_id FROM award_nominee WHERE category_id = ?`, categoryId).map((r) => r.subject_id));
  if (!ids.has(left) || !ids.has(right)) throw new RepoError("invalid", "Both must be nominees in this category.");
  const r = db.prepare(`INSERT INTO arena_match (uid, subject, scope, left_id, right_id, result, created_at) VALUES (?,?,?,?,?,?,?) RETURNING id`).get(crypto.randomUUID(), k.subject, voteScope(k), left, right, result, now()) as { id: number };
  return { id: r.id };
}
export function undoVote(categoryId: number, db: DB = getDb()) {
  const k = categoryRow(db, categoryId);
  assertDraft(db, Number(k.ceremony_id));
  const last = one<{ id: number }>(db, `SELECT id FROM arena_match WHERE scope = ? AND undone_at IS NULL ORDER BY id DESC LIMIT 1`, voteScope(k));
  if (!last) throw new RepoError("not_found", "No vote to undo.");
  db.prepare(`UPDATE arena_match SET undone_at = ? WHERE id = ?`).run(now(), last.id);
  return { id: last.id };
}

/** Next pair to compare: the pair with the fewest direct votes, closest in the current fit. */
function nextPair(ids: number[], votes: Match[]): [number, number] | null {
  if (ids.length < 2) return null;
  const f = fit(ids, votes);
  const count = new Map<string, number>();
  for (const v of votes) {
    const key = v.left < v.right ? `${v.left}-${v.right}` : `${v.right}-${v.left}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  let best: [number, number] | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) {
      const [a, b] = [ids[i], ids[j]];
      const n = count.get(a < b ? `${a}-${b}` : `${b}-${a}`) ?? 0;
      const score = n * 10 + Math.abs((f.theta.get(a) ?? 0) - (f.theta.get(b) ?? 0));
      if (score < bestScore) (bestScore = score), (best = [a, b]);
    }
  return best;
}

export interface BracketMatch {
  round: number;
  a: number | null;
  b: number | null;
  /** Decided by your latest vote between the two; null until you vote. */
  winner: number | null;
}
/**
 * A single-elimination bracket seeded by nominee order (1 v last, 2 v second-to-last…). Matches are
 * decided only by your votes; a bye advances automatically. The bracket never chooses the category
 * winner — it suggests, you choose.
 */
export function bracketFor(ids: number[], votes: Match[]): BracketMatch[][] {
  if (ids.length < 2) return [];
  const size = 2 ** Math.ceil(Math.log2(ids.length));
  const seeds: (number | null)[] = [...ids, ...Array(size - ids.length).fill(null)];
  const latest = (a: number, b: number): number | null => {
    for (let i = votes.length - 1; i >= 0; i--) {
      const v = votes[i];
      if ((v.left === a && v.right === b) || (v.left === b && v.right === a)) {
        if (v.result === "left") return v.left;
        if (v.result === "right") return v.right;
        if (v.result === "tie") return null;
      }
    }
    return null;
  };
  let round: (number | null)[] = [];
  for (let i = 0; i < size / 2; i++) round.push(seeds[i], seeds[size - 1 - i]);
  const rounds: BracketMatch[][] = [];
  let r = 1;
  while (round.length >= 2) {
    const ms: BracketMatch[] = [];
    const next: (number | null)[] = [];
    for (let i = 0; i < round.length; i += 2) {
      const a = round[i], b = round[i + 1];
      const winner = a != null && b != null ? latest(a, b) : (a ?? b);
      ms.push({ round: r, a, b, winner: a != null && b != null ? winner : null });
      next.push(winner);
    }
    rounds.push(ms);
    round = next;
    r++;
  }
  return rounds;
}

// ---- the ceremony view ---------------------------------------------------------------------------

export interface NomineeView {
  id: number;
  status: NomineeStatus;
  note: string;
  card: SubjectCard;
  /** From your votes in this category (helps you decide; never decides for you). */
  voteRating: number | null;
  votes: number;
}
export interface CategoryView {
  id: number;
  name: string;
  subject: AwardSubject;
  kinds: MediaType[];
  note: string;
  nominees: NomineeView[];
  winner: NomineeView | null;
  pair: [SubjectCard, SubjectCard] | null;
  bracket: { round: number; a: SubjectCard | null; b: SubjectCard | null; winner: number | null }[][];
  voteCount: number;
}
export function ceremonyView(id: number, db: DB = getDb()) {
  const c = ceremonyRow(db, id);
  const cats = all<Record<string, unknown>>(db, `SELECT k.*, ? AS cuid FROM award_category k WHERE k.ceremony_id = ? ORDER BY k.position, k.id`, c.uid, id);
  const categories: CategoryView[] = cats.map((k) => {
    const noms = all<Record<string, unknown>>(db, `SELECT * FROM award_nominee WHERE category_id = ? ORDER BY CASE status WHEN 'winner' THEN 0 WHEN 'shortlist' THEN 1 WHEN 'honorable' THEN 2 ELSE 3 END, position, id`, k.id);
    const cardOf = resolveSubjectMap(noms.map((n) => ({ subject: n.subject as SubjectKind, id: Number(n.subject_id) })), db);
    const votes = votesOf(db, k);
    const ids = noms.map((n) => Number(n.subject_id));
    const f = votes.length ? fit(ids, votes) : null;
    // Server-side pairing uses the real subject ids; what is sent for a withheld nominee is an
    // opaque card (id 0) with no note, rating or vote count.
    const sidOf = new Map<NomineeView, number>();
    const nominees: NomineeView[] = noms.flatMap((n) => {
      const card = cardOf.get(`${n.subject}:${n.subject_id}`);
      if (!card) return [];
      const sid = Number(n.subject_id);
      const hidden = Boolean(card.withheld);
      const v: NomineeView = { id: Number(n.id), status: n.status as NomineeStatus, note: hidden ? "" : String(n.note ?? ""), card, voteRating: !hidden && f && (f.games.get(sid) ?? 0) > 0 ? toRating(f.theta.get(sid)!) : null, votes: hidden ? 0 : (f?.games.get(sid) ?? 0) };
      sidOf.set(v, sid);
      return [v];
    });
    const contenders = nominees.filter((n) => n.status !== "honorable").map((n) => sidOf.get(n)!);
    const p = c.status === "draft" ? nextPair(contenders, votes) : null;
    const cardById = new Map(nominees.map((n) => [sidOf.get(n)!, n.card]));
    const publicId = (sid: number | null) => (sid == null ? null : cardById.get(sid)?.withheld ? 0 : sid);
    const seeded = [...nominees].filter((n) => n.status !== "honorable").sort((a, b) => (b.voteRating ?? 0) - (a.voteRating ?? 0)).map((n) => sidOf.get(n)!);
    return {
      id: Number(k.id), name: String(k.name), subject: k.subject as AwardSubject, kinds: parseKinds(k.kinds), note: String(k.note ?? ""), nominees,
      winner: nominees.find((n) => n.status === "winner") ?? null,
      pair: p ? [cardById.get(p[0])!, cardById.get(p[1])!] : null,
      bracket: bracketFor(seeded, votes).map((rd) => rd.map((m) => ({ round: m.round, a: m.a != null ? cardById.get(m.a) ?? null : null, b: m.b != null ? cardById.get(m.b) ?? null : null, winner: publicId(m.winner) }))),
      voteCount: votes.length,
    };
  });
  return {
    id, uid: String(c.uid), name: String(c.name), year: (c.year as number) ?? null, fromDay: String(c.from_day), toDay: String(c.to_day), status: c.status as "draft" | "final",
    finalizedAt: (c.finalized_at as string) ?? null, note: String(c.note ?? ""), categories,
  };
}

/** Suggestions for a category (grounded in the period), minus current nominees. */
export function suggestionsFor(categoryId: number, db: DB = getDb(), limit = 12): { reason: string; rating: number | null; card: SubjectCard }[] {
  const have = new Set(all<{ k: string }>(db, `SELECT subject || ':' || subject_id AS k FROM award_nominee WHERE category_id = ?`, categoryId).map((r) => r.k));
  const el = eligibleFor(categoryId, db).filter((e) => !have.has(`${e.subject}:${e.id}`)).slice(0, limit);
  const cards = resolveSubjects(el.map((e) => ({ subject: e.subject, id: e.id })), db);
  return el.flatMap((e) => {
    const card = cards.find((x) => x.subject === e.subject && x.id === e.id);
    return card && !card.withheld ? [{ reason: e.reason, rating: e.rating, card }] : [];
  });
}

/** The ceremony for a calendar year, if you made one (used for a link from Wrapped). */
export function ceremonyForYear(year: number, db: DB = getDb()): { id: number; name: string; status: string } | null {
  return one<{ id: number; name: string; status: string }>(db, `SELECT id, name, status FROM award_ceremony WHERE year = ? ORDER BY id LIMIT 1`, year) ?? null;
}
