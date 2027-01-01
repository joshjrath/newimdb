import { getDb, type DB } from "../../db";
import { MEDIA_TYPES, type MediaType } from "../../domain/types";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { ensureBuiltins, listCriteria, scoresFor, setScores } from "../../repo/eco/ratings";
import { all, halfStar, mediaRef, newUid, now, one } from "../../repo/eco/util";
import { deleteUndoable } from "../../repo/eco/exactDelete";

/**
 * Rating Laboratory. Rules that never bend:
 *  - Your overall rating (review.rating, character.rating) is stored and shown EXACTLY as you set
 *    it. Criteria, weights and templates produce a separate, labelled "criteria average".
 *  - The only scale is 0.5–5 in half stars. Other scales (10-point, 100-point, letter) are
 *    derived VIEWS, computed on display and never stored.
 *  - Nothing is required: every criterion is optional.
 *  - History is appended from now on. Nothing in the past is invented or back-filled.
 */

export type LabSubject = "media" | "segment" | "story_part" | "arc" | "unit" | "character" | "moment" | "franchise" | "game_item" | "theme_song" | "lore";
export const LAB_SUBJECTS: LabSubject[] = ["media", "segment", "story_part", "arc", "unit", "character", "moment", "franchise", "game_item", "theme_song", "lore"];
export type HistoryContext = "first" | "rewatch" | "revisit" | "update";

// ---- criteria ------------------------------------------------------------------------------

/** Character criteria (prefixed so they never collide with a title criterion of the same name). */
export const CHARACTER_CRITERIA = [
  { key: "char_personality", label: "Personality", description: "Who they are: voice, charm, presence." },
  { key: "char_development", label: "Development", description: "How they change (or meaningfully don't)." },
  { key: "char_design", label: "Design", description: "Look, silhouette, costume, animation." },
  { key: "char_writing", label: "Writing", description: "Dialogue and how well they're written." },
  { key: "char_motivation", label: "Motivation", description: "Do their goals make sense and matter?" },
  { key: "char_powers", label: "Powers & abilities", description: "How interesting their abilities are." },
  { key: "char_combat_iq", label: "Combat intelligence", description: "How cleverly they fight." },
  { key: "char_emotional", label: "Emotional impact", description: "How much they made you feel." },
  { key: "char_antagonist", label: "Antagonist effectiveness", description: "As a threat or opposing force." },
  { key: "char_enjoyment", label: "Enjoyment", description: "How much you simply enjoy them." },
] as const;

/** Extra criteria the default templates use (created only when you first score one). */
const TEMPLATE_CRITERIA: Record<string, { label: string; description: string }> = {
  worldbuilding: { label: "Worldbuilding", description: "The setting and how it holds together." },
  animation: { label: "Animation", description: "Motion, direction and visual craft." },
  music: { label: "Music", description: "Score and soundtrack." },
  fights: { label: "Fights", description: "Choreography and stakes of the action." },
  emotion: { label: "Emotion", description: "How much it moved you." },
  ending: { label: "Ending", description: "How well it lands." },
  world: { label: "World", description: "Setting, level design, exploration." },
  combat: { label: "Combat", description: "Feel and depth of the combat." },
  progression: { label: "Progression", description: "Growth, unlocks and pacing of rewards." },
  difficulty: { label: "Difficulty", description: "How fair and satisfying the challenge is." },
  replayability: { label: "Replayability", description: "Reason to come back." },
  technical: { label: "Technical", description: "Performance, stability, polish." },
  cinematography: { label: "Cinematography", description: "Camera and image." },
  acting: { label: "Acting", description: "Performances." },
  prose: { label: "Prose", description: "The writing itself." },
  art: { label: "Art", description: "Illustration and paneling." },
};

export interface LabCriterion {
  key: string;
  label: string;
  description: string;
  weight: number;
}
function critRows(db: DB) {
  return all<Record<string, unknown>>(db, `SELECT key, label, kinds, weight, hidden, description FROM rating_criterion ORDER BY position, key`);
}
const kindsOf = (r: Record<string, unknown>): string[] => {
  try {
    return JSON.parse(String(r.kinds || "[]"));
  } catch {
    return [];
  }
};

/** Create the character criteria if (and only if) they don't exist yet. Existing rows are never changed. */
export function ensureCharacterCriteria(db: DB = getDb()) {
  const ins = db.prepare(`INSERT OR IGNORE INTO rating_criterion (key, label, kinds, weight, position, hidden, builtin, created_at, description) VALUES (?,?,?,1,?,0,1,?,?)`);
  CHARACTER_CRITERIA.forEach((c, i) => ins.run(c.key, c.label, JSON.stringify(["character"]), 100 + i, now(), c.description));
}

/** Criteria offered for a subject. Title kinds use the existing per-kind criteria. */
export function criteriaFor(subject: LabSubject | MediaType, db: DB = getDb()): LabCriterion[] {
  if (subject === "character") {
    const have = new Map(critRows(db).filter((r) => kindsOf(r).includes("character") && !Number(r.hidden)).map((r) => [String(r.key), r]));
    // Not yet created: offer the defaults read-only (created on first score).
    const list = have.size ? [...have.values()] : CHARACTER_CRITERIA.map((c) => ({ key: c.key, label: c.label, description: c.description, weight: 1 }));
    return list.map((r) => ({ key: String(r.key), label: String(r.label), description: String(r.description ?? ""), weight: Number(r.weight ?? 1) }));
  }
  if ((MEDIA_TYPES as readonly string[]).includes(subject)) {
    const desc = new Map(critRows(db).map((r) => [String(r.key), String(r.description ?? "")]));
    return listCriteria(db, subject).filter((c) => !c.hidden).map((c) => ({ key: c.key, label: c.label, description: desc.get(c.key) ?? "", weight: c.weight }));
  }
  // Parts of a work (arcs, seasons, chapters, moments…): the general criteria (kinds = []).
  return critRows(db).filter((r) => !Number(r.hidden) && kindsOf(r).length === 0).map((r) => ({ key: String(r.key), label: String(r.label), description: String(r.description ?? ""), weight: Number(r.weight ?? 1) }));
}

/** Make sure a criterion key exists before scoring it (never changes an existing one). */
function ensureCriterion(db: DB, key: string, kinds: string[]) {
  if (one(db, `SELECT 1 FROM rating_criterion WHERE key = ?`, key)) return;
  // The built-ins (story, acting…) are created lazily by listCriteria; a score can come first.
  ensureBuiltins(db);
  if (one(db, `SELECT 1 FROM rating_criterion WHERE key = ?`, key)) return;
  const cc = CHARACTER_CRITERIA.find((c) => c.key === key);
  if (cc) return ensureCharacterCriteria(db);
  const t = TEMPLATE_CRITERIA[key];
  if (!t) throw new RepoError("invalid", `There's no criterion "${key}". Add it in Rating Lab first.`);
  const pos = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), -1) + 1 n FROM rating_criterion`)!.n);
  db.prepare(`INSERT INTO rating_criterion (key, label, kinds, weight, position, hidden, builtin, created_at, description) VALUES (?,?,?,1,?,0,0,?,?)`).run(key, t.label, JSON.stringify(kinds), pos, now(), t.description);
}

export function setCriterionDescription(key: string, description: string, db: DB = getDb()) {
  const r = one<{ description: string }>(db, `SELECT description FROM rating_criterion WHERE key = ?`, key);
  if (!r) throw new RepoError("not_found", "That criterion no longer exists.");
  db.prepare(`UPDATE rating_criterion SET description = ? WHERE key = ?`).run(description.slice(0, 500), key);
  return { before: r.description };
}

// ---- scores & ratings ------------------------------------------------------------------------

export interface Score {
  criterion: string;
  score: number;
  note: string;
}
export function scoresOf(subject: LabSubject, id: number, db: DB = getDb()): Score[] {
  if (subject === "media") return scoresFor(id, db);
  return all<Score>(db, `SELECT criterion, score, note FROM subject_score WHERE subject = ? AND subject_id = ? ORDER BY criterion`, subject, id);
}

function subjectExists(db: DB, subject: LabSubject, id: number) {
  const table: Record<LabSubject, string> = { media: "media", segment: "segment", story_part: "story_part", arc: "arc", unit: "reading_unit", character: "character", moment: "moment", franchise: "franchise", game_item: "game_item", theme_song: "theme_song", lore: "lore_entity" };
  if (!one(db, `SELECT 1 FROM ${table[subject]} WHERE id = ?`, id)) throw new RepoError("not_found", "That no longer exists.");
}
const history = (db: DB, subject: string, id: number, criterion: string | null, score: number | null, context: HistoryContext, note = "") =>
  db.prepare(`INSERT INTO rating_history (subject, subject_id, criterion, score, context, recorded_at, note) VALUES (?,?,?,?,?,?,?)`).run(subject, id, criterion, score, context, now(), note.slice(0, 500));

/**
 * Set or clear criterion scores on any subject. For titles this uses the existing criterion
 * scores (review.rating is NEVER touched). Returns the previous scores for an exact undo.
 */
export function setSubjectScores(subject: LabSubject, id: number, scores: { criterion: string; score: number | null; note?: string }[], context: HistoryContext = "update", db: DB = getDb()): { before: Score[]; after: Score[] } {
  subjectExists(db, subject, id);
  const before = scoresOf(subject, id, db);
  db.transaction(() => {
    const kinds = subject === "media" ? [mediaRef(db, id).type] : subject === "character" ? ["character"] : [];
    for (const s of scores) {
      halfStar(s.score);
      if (s.score != null) ensureCriterion(db, s.criterion, kinds);
    }
    if (subject === "media") setScores(id, scores, db);
    else
      for (const s of scores) {
        if (s.score == null) db.prepare(`DELETE FROM subject_score WHERE subject = ? AND subject_id = ? AND criterion = ?`).run(subject, id, s.criterion);
        else
          db.prepare(`INSERT INTO subject_score (subject, subject_id, criterion, score, note, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(subject, subject_id, criterion) DO UPDATE SET score = excluded.score, note = excluded.note, updated_at = excluded.updated_at`).run(
            subject, id, s.criterion.slice(0, 40), s.score, (s.note ?? "").slice(0, 1000), now(),
          );
      }
    const prev = new Map(before.map((b) => [b.criterion, b.score]));
    for (const s of scores) if ((prev.get(s.criterion) ?? null) !== s.score) history(db, subject, id, s.criterion, s.score, context);
    audit(db, "lab_scores", subject, id, { count: scores.length });
  })();
  return { before, after: scoresOf(subject, id, db) };
}
/** Put scores back exactly as they were (undo). */
export function restoreSubjectScores(subject: LabSubject, id: number, before: Score[], db: DB = getDb()) {
  const now_ = scoresOf(subject, id, db);
  const keys = new Set([...now_.map((s) => s.criterion), ...before.map((s) => s.criterion)]);
  const b = new Map(before.map((s) => [s.criterion, s]));
  return setSubjectScores(subject, id, [...keys].map((k) => ({ criterion: k, score: b.get(k)?.score ?? null, note: b.get(k)?.note ?? "" })), "update", db);
}

export interface SubjectRating {
  rating: number | null;
  review: string;
  favorite: boolean;
}
/** Overall rating/review for a PART of a work (arc, season, moment…). Titles keep review.rating. */
export function getSubjectRating(subject: LabSubject, id: number, db: DB = getDb()): SubjectRating | null {
  const r = one<Record<string, unknown>>(db, `SELECT rating, review, favorite FROM subject_rating WHERE subject = ? AND subject_id = ?`, subject, id);
  return r ? { rating: (r.rating as number) ?? null, review: String(r.review ?? ""), favorite: Number(r.favorite) === 1 } : null;
}
export function setSubjectRating(subject: Exclude<LabSubject, "media" | "character" | "unit">, id: number, patch: Partial<SubjectRating>, context: HistoryContext = "update", db: DB = getDb()) {
  subjectExists(db, subject, id);
  if (patch.rating !== undefined) halfStar(patch.rating);
  const before = getSubjectRating(subject, id, db);
  const next = { rating: before?.rating ?? null, review: before?.review ?? "", favorite: before?.favorite ?? false, ...patch };
  db.prepare(`INSERT INTO subject_rating (subject, subject_id, rating, review, favorite, created_at, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(subject, subject_id) DO UPDATE SET rating = excluded.rating, review = excluded.review, favorite = excluded.favorite, updated_at = excluded.updated_at`).run(
    subject, id, next.rating, next.review.slice(0, 10000), next.favorite ? 1 : 0, now(), now(),
  );
  if (patch.rating !== undefined && patch.rating !== (before?.rating ?? null)) history(db, subject, id, null, patch.rating, context);
  return { before, after: getSubjectRating(subject, id, db) };
}
export function restoreSubjectRating(subject: LabSubject, id: number, before: SubjectRating | null, db: DB = getDb()) {
  if (!before) db.prepare(`DELETE FROM subject_rating WHERE subject = ? AND subject_id = ?`).run(subject, id);
  else db.prepare(`UPDATE subject_rating SET rating = ?, review = ?, favorite = ?, updated_at = ? WHERE subject = ? AND subject_id = ?`).run(before.rating, before.review, before.favorite ? 1 : 0, now(), subject, id);
  return { ok: true };
}

/** Weighted mean of criteria (for display beside — never instead of — the overall rating). */
export function weightedAverage(scores: Score[], crit: LabCriterion[], weights?: Record<string, number>): number | null {
  const w = new Map(crit.map((c) => [c.key, c.weight]));
  let t = 0, n = 0;
  for (const s of scores) {
    const k = weights?.[s.criterion] ?? w.get(s.criterion) ?? 1;
    t += k * s.score;
    n += k;
  }
  return n ? Math.round((t / n) * 100) / 100 : null;
}

/** Derived, labelled views of a 0.5–5 value. Display only; never stored. */
export function derivedViews(v: number | null) {
  if (v == null) return null;
  const letter = v >= 4.75 ? "S" : v >= 4.25 ? "A" : v >= 3.5 ? "B" : v >= 2.75 ? "C" : v >= 2 ? "D" : "F";
  return { tenPoint: Math.round(v * 20) / 10, hundred: Math.round(v * 20), letter, note: "Derived from your 0.5–5 rating for display only." };
}

// ---- history ---------------------------------------------------------------------------------

export interface HistoryRow {
  criterion: string | null;
  score: number | null;
  context: HistoryContext;
  recordedAt: string;
  note: string;
}
export function ratingHistory(subject: LabSubject, id: number, db: DB = getDb(), limit = 100): HistoryRow[] {
  return all<Record<string, unknown>>(db, `SELECT criterion, score, context, recorded_at, note FROM rating_history WHERE subject = ? AND subject_id = ? ORDER BY recorded_at DESC, id DESC LIMIT ?`, subject, id, limit).map((r) => ({
    criterion: (r.criterion as string) ?? null, score: (r.score as number) ?? null, context: r.context as HistoryContext, recordedAt: String(r.recorded_at), note: String(r.note ?? ""),
  }));
}
/** Record a snapshot of the current overall rating with a context (e.g. after a rewatch). */
export function recordRatingSnapshot(subject: LabSubject, id: number, context: HistoryContext, note = "", db: DB = getDb()) {
  subjectExists(db, subject, id);
  const cur = subject === "media" ? one<{ r: number | null }>(db, `SELECT rating r FROM review WHERE media_id = ?`, id)?.r ?? null
    : subject === "character" ? one<{ r: number | null }>(db, `SELECT rating r FROM character WHERE id = ?`, id)?.r ?? null
    : getSubjectRating(subject, id, db)?.rating ?? null;
  if (cur == null) throw new RepoError("invalid", "Rate it first; there's nothing to record yet.");
  history(db, subject, id, null, cur, context, note);
  return ratingHistory(subject, id, db, 20);
}

// ---- templates -------------------------------------------------------------------------------

export interface Template {
  id: number | null;
  uid: string | null;
  name: string;
  subject: string;
  kinds: string[];
  criteria: { key: string; weight: number }[];
  isDefault: boolean;
  builtin: boolean;
}
const C = (keys: string[]) => keys.map((key) => ({ key, weight: 1 }));
/** Built-in suggestions (not stored until you save your own copy). */
export const DEFAULT_TEMPLATES: Template[] = [
  { id: null, uid: null, name: "Anime", subject: "media", kinds: ["anime"], criteria: C(["story", "characters", "worldbuilding", "animation", "sound", "music", "fights", "pacing", "emotion", "ending"]), isDefault: true, builtin: true },
  { id: null, uid: null, name: "Games", subject: "media", kinds: ["game"], criteria: C(["gameplay", "story", "characters", "world", "combat", "progression", "difficulty", "sound", "replayability", "technical"]), isDefault: true, builtin: true },
  { id: null, uid: null, name: "Film & TV", subject: "media", kinds: ["movie", "tv"], criteria: C(["story", "characters", "acting", "cinematography", "sound", "pacing", "emotion", "ending"]), isDefault: true, builtin: true },
  { id: null, uid: null, name: "Books", subject: "media", kinds: ["book"], criteria: C(["story", "characters", "prose", "worldbuilding", "pacing", "emotion", "ending"]), isDefault: true, builtin: true },
  { id: null, uid: null, name: "Manga & comics", subject: "media", kinds: ["manga", "comic"], criteria: C(["story", "characters", "art", "worldbuilding", "pacing", "emotion", "ending"]), isDefault: true, builtin: true },
  { id: null, uid: null, name: "Characters", subject: "character", kinds: [], criteria: C(CHARACTER_CRITERIA.map((c) => c.key)), isDefault: true, builtin: true },
];

export function listTemplates(db: DB = getDb()): Template[] {
  const mine = all<Record<string, unknown>>(db, `SELECT * FROM rating_template ORDER BY name COLLATE NOCASE`).map((r) => ({
    id: Number(r.id), uid: String(r.uid), name: String(r.name), subject: String(r.subject), kinds: JSON.parse(String(r.kinds || "[]")), criteria: JSON.parse(String(r.criteria || "[]")), isDefault: Number(r.is_default) === 1, builtin: false,
  }));
  // Your own default for a kind replaces the built-in suggestion for that kind.
  const covered = new Set(mine.filter((t) => t.isDefault).flatMap((t) => (t.subject === "character" ? ["character"] : t.kinds)));
  return [...mine, ...DEFAULT_TEMPLATES.filter((t) => !(t.subject === "character" ? covered.has("character") : t.kinds.every((k) => covered.has(k))))];
}
/** Template that applies to a title kind (yours first, then built-in), or null. */
export function templateFor(kindOrSubject: string, db: DB = getDb()): Template | null {
  const list = listTemplates(db);
  return (kindOrSubject === "character" ? list.find((t) => t.subject === "character" && t.isDefault) : list.find((t) => t.isDefault && t.subject === "media" && t.kinds.includes(kindOrSubject))) ?? null;
}
export function saveTemplate(t: { id?: number; name: string; subject: "media" | "character" | "part"; kinds: string[]; criteria: { key: string; weight: number }[]; isDefault?: boolean }, db: DB = getDb()) {
  const name = t.name.trim().slice(0, 80);
  if (!name) throw new RepoError("invalid", "Name the template.");
  if (!t.criteria.length) throw new RepoError("invalid", "Pick at least one criterion.");
  for (const c of t.criteria) if (!(c.weight >= 0 && c.weight <= 10)) throw new RepoError("invalid", "Weights go from 0 to 10.");
  const crit = JSON.stringify(t.criteria.map((c) => ({ key: c.key.slice(0, 40), weight: c.weight })));
  return db.transaction(() => {
    if (t.isDefault) {
      // Only one default per kind: older defaults for the same kinds stop being default (they stay saved).
      for (const r of all<{ id: number; kinds: string; subject: string }>(db, `SELECT id, kinds, subject FROM rating_template WHERE is_default = 1`))
        if (r.id !== t.id && r.subject === t.subject && (t.subject === "character" || JSON.parse(r.kinds).some((k: string) => t.kinds.includes(k)))) db.prepare(`UPDATE rating_template SET is_default = 0 WHERE id = ?`).run(r.id);
    }
    if (t.id) {
      if (!one(db, `SELECT 1 FROM rating_template WHERE id = ?`, t.id)) throw new RepoError("not_found", "That template no longer exists.");
      db.prepare(`UPDATE rating_template SET name = ?, subject = ?, kinds = ?, criteria = ?, is_default = ?, updated_at = ? WHERE id = ?`).run(name, t.subject, JSON.stringify(t.kinds), crit, t.isDefault ? 1 : 0, now(), t.id);
      return { id: t.id };
    }
    const r = db.prepare(`INSERT INTO rating_template (uid, name, subject, kinds, criteria, is_default, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?) RETURNING id`).get(newUid(), name, t.subject, JSON.stringify(t.kinds), crit, t.isDefault ? 1 : 0, now(), now()) as { id: number };
    return { id: r.id };
  })();
}

/** Templates hold no scores (those stay with the criteria), so removing one loses nothing else. */
export const deleteTemplate = (id: number, db: DB = getDb()) => deleteUndoable(db, "rating_template", { id }, "rating template");

// ---- the lab overview -------------------------------------------------------------------------

export interface LabTitle {
  mediaId: number;
  title: string;
  type: MediaType;
  posterUrl: string | null;
  overall: number | null;
  criteriaAverage: number | null;
  scored: number;
}
/** Titles you've rated, with how far their criteria go (paged). */
export function labOverview(opts: { kind?: MediaType; page?: number; pageSize?: number; filter?: "all" | "scored" | "unscored" } = {}, db: DB = getDb()) {
  const pageSize = Math.min(opts.pageSize ?? 40, 100);
  const page = Math.max(opts.page ?? 1, 1);
  const where = [`r.rating IS NOT NULL`];
  const args: unknown[] = [];
  if (opts.kind) where.push(`m.type = ?`), args.push(opts.kind);
  if (opts.filter === "scored") where.push(`EXISTS (SELECT 1 FROM criterion_score s WHERE s.media_id = m.id)`);
  if (opts.filter === "unscored") where.push(`NOT EXISTS (SELECT 1 FROM criterion_score s WHERE s.media_id = m.id)`);
  const total = one<{ n: number }>(db, `SELECT COUNT(*) n FROM media m JOIN review r ON r.media_id = m.id WHERE ${where.join(" AND ")}`, ...args)!.n;
  const rows = all<Record<string, unknown>>(db, `SELECT m.id, m.title, m.type, m.poster_url, r.rating FROM media m JOIN review r ON r.media_id = m.id WHERE ${where.join(" AND ")} ORDER BY r.updated_at DESC, m.id DESC LIMIT ? OFFSET ?`, ...args, pageSize, (page - 1) * pageSize);
  const items: LabTitle[] = rows.map((r) => {
    const s = scoresFor(Number(r.id), db);
    return { mediaId: Number(r.id), title: String(r.title), type: r.type as MediaType, posterUrl: (r.poster_url as string) ?? null, overall: (r.rating as number) ?? null, criteriaAverage: weightedAverage(s, criteriaFor(r.type as MediaType, db)), scored: s.length };
  });
  const recent = all<Record<string, unknown>>(db, `SELECT subject, subject_id, criterion, score, context, recorded_at FROM rating_history ORDER BY recorded_at DESC, id DESC LIMIT 12`);
  return { items, total, page, pageSize, recent };
}

/** One title in the lab: overall (as stored), template, criteria, history. */
export function labTitle(mediaId: number, db: DB = getDb()) {
  const m = mediaRef(db, mediaId);
  const overall = one<{ rating: number | null }>(db, `SELECT rating FROM review WHERE media_id = ?`, mediaId)?.rating ?? null;
  const tpl = templateFor(m.type, db);
  const existing = criteriaFor(m.type, db);
  const keys = new Set(existing.map((c) => c.key));
  // Template criteria not created yet are offered with their default label (created on first score).
  const extra = (tpl?.criteria ?? []).filter((c) => !keys.has(c.key) && TEMPLATE_CRITERIA[c.key]).map((c) => ({ key: c.key, label: TEMPLATE_CRITERIA[c.key].label, description: TEMPLATE_CRITERIA[c.key].description, weight: c.weight }));
  const order = tpl ? tpl.criteria.map((c) => c.key) : [];
  const crit = [...existing, ...extra].sort((a, b) => (order.indexOf(a.key) + 1 || 999) - (order.indexOf(b.key) + 1 || 999));
  const scores = scoresFor(mediaId, db);
  const weights = tpl ? Object.fromEntries(tpl.criteria.map((c) => [c.key, c.weight])) : undefined;
  const avg = weightedAverage(scores, crit, weights);
  return { media: m, overall, overallViews: derivedViews(overall), template: tpl, criteria: crit, scores, criteriaAverage: avg, criteriaViews: derivedViews(avg), history: ratingHistory("media", mediaId, db, 30) };
}
