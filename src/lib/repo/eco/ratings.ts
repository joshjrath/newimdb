import { getDb } from "../../db";
import { shouldHide, type Progress } from "../../spoiler/shield";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, halfStar, mediaRef, newUid, now, one, touchMedia, type Row } from "./util";
import { deleteUndoable } from "./exactDelete";

/**
 * Detailed ratings. Criteria are optional, use the same half-star scale, and NEVER change the
 * overall rating (review.rating): the summary below is shown beside it, labelled, not instead.
 */
export interface Criterion {
  key: string;
  label: string;
  kinds: string[];
  weight: number;
  position: number;
  hidden: boolean;
  builtin: boolean;
}
export const BUILTIN_CRITERIA: Omit<Criterion, "position" | "hidden" | "builtin">[] = [
  { key: "story", label: "Story", kinds: [], weight: 1 },
  { key: "characters", label: "Characters", kinds: [], weight: 1 },
  { key: "visuals", label: "Visuals", kinds: ["movie", "tv", "anime", "game", "manga", "comic"], weight: 1 },
  { key: "sound", label: "Sound & music", kinds: ["movie", "tv", "anime", "game"], weight: 1 },
  { key: "gameplay", label: "Gameplay", kinds: ["game"], weight: 1 },
  { key: "writing", label: "Writing", kinds: ["book", "manga", "comic"], weight: 1 },
  { key: "art", label: "Art", kinds: ["manga", "comic"], weight: 1 },
  { key: "pacing", label: "Pacing", kinds: [], weight: 1 },
  { key: "enjoyment", label: "Enjoyment", kinds: [], weight: 1 },
  { key: "rewatch", label: "Replay value", kinds: [], weight: 1 },
];
function ensureBuiltins(db: ReturnType<typeof getDb>) {
  const ins = db.prepare(`INSERT OR IGNORE INTO rating_criterion (key, label, kinds, weight, position, builtin, created_at) VALUES (?,?,?,?,?,1,?)`);
  BUILTIN_CRITERIA.forEach((c, i) => ins.run(c.key, c.label, JSON.stringify(c.kinds), c.weight, i, now()));
}
const mapC = (r: Row): Criterion => ({ key: String(r.key), label: String(r.label), kinds: JSON.parse(String(r.kinds || "[]")), weight: Number(r.weight), position: Number(r.position), hidden: Boolean(r.hidden), builtin: Boolean(r.builtin) });
export function listCriteria(db = getDb(), kind?: string): Criterion[] {
  ensureBuiltins(db);
  return all(db, `SELECT * FROM rating_criterion ORDER BY position, key`).map(mapC).filter((c) => !kind || !c.kinds.length || c.kinds.includes(kind));
}
export function saveCriterion(c: { key?: string; label: string; kinds?: string[]; weight?: number; hidden?: boolean; position?: number }, db = getDb()): Criterion[] {
  ensureBuiltins(db);
  const key = (c.key ?? c.label).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
  if (!key || !c.label.trim()) throw new RepoError("invalid", "Give the criterion a name.");
  if (c.weight != null && !(c.weight >= 0 && c.weight <= 10)) throw new RepoError("invalid", "Weight goes from 0 to 10.");
  const pos = c.position ?? Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), -1) + 1 n FROM rating_criterion`)!.n);
  db.prepare(`INSERT INTO rating_criterion (key, label, kinds, weight, position, hidden, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET label = excluded.label, kinds = excluded.kinds, weight = excluded.weight, hidden = excluded.hidden, position = COALESCE(?, position)`).run(
    key, c.label.trim().slice(0, 60), JSON.stringify(c.kinds ?? []), c.weight ?? 1, pos, c.hidden ? 1 : 0, now(), c.position ?? null,
  );
  return listCriteria(db);
}
/** Custom criteria can be deleted (their scores stay in the backup until you delete them too); built-ins can only be hidden. */
export function deleteCriterion(key: string, db = getDb()) {
  const r = one(db, `SELECT builtin FROM rating_criterion WHERE key = ?`, key);
  if (r?.builtin) throw new RepoError("invalid", "Built-in criteria can be hidden, not deleted.");
  return deleteUndoable(db, "rating_criterion", { key }, "criterion"); // its scores come back too
}

export interface CriterionScore {
  criterion: string;
  score: number;
  note: string;
}
export const scoresFor = (mediaId: number, db = getDb()): CriterionScore[] => all<CriterionScore>(db, `SELECT criterion, score, note FROM criterion_score WHERE media_id = ? ORDER BY criterion`, mediaId);

/** Set or clear scores. Returns the previous ones for an exact undo. Never touches review.rating. */
export function setScores(mediaId: number, scores: { criterion: string; score: number | null; note?: string }[], db = getDb()): CriterionScore[] {
  mediaRef(db, mediaId);
  const before = scoresFor(mediaId, db);
  db.transaction(() => {
    for (const s of scores) {
      if (s.score == null) db.prepare(`DELETE FROM criterion_score WHERE media_id = ? AND criterion = ?`).run(mediaId, s.criterion);
      else
        db.prepare(`INSERT INTO criterion_score (media_id, criterion, score, note, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(media_id, criterion) DO UPDATE SET score = excluded.score, note = excluded.note, updated_at = excluded.updated_at`).run(
          mediaId, s.criterion.slice(0, 40), halfStar(s.score), (s.note ?? "").slice(0, 1000), now(),
        );
    }
    touchMedia(db, mediaId);
    audit(db, "set_scores", "media", mediaId, { count: scores.length });
  })();
  return before;
}
export function restoreScores(mediaId: number, before: CriterionScore[], db = getDb()) {
  db.transaction(() => {
    db.prepare(`DELETE FROM criterion_score WHERE media_id = ?`).run(mediaId);
    const ins = db.prepare(`INSERT INTO criterion_score (media_id, criterion, score, note, updated_at) VALUES (?,?,?,?,?)`);
    for (const s of before) ins.run(mediaId, s.criterion, s.score, s.note, now());
  })();
}
/** Weighted mean of the scores you gave, for display beside (never instead of) your overall rating. */
export function criteriaSummary(mediaId: number, db = getDb()): { average: number | null; count: number } {
  const weights = new Map(listCriteria(db).map((c) => [c.key, c.weight]));
  const s = scoresFor(mediaId, db);
  let w = 0, t = 0;
  for (const x of s) {
    const k = weights.get(x.criterion) ?? 1;
    w += k;
    t += k * x.score;
  }
  return { average: w ? Math.round((t / w) * 100) / 100 : null, count: s.length };
}

// ---- characters -------------------------------------------------------------------------

export type CharacterRole = "protagonist" | "antagonist" | "supporting" | "minor" | "other";
export interface Character {
  id: number;
  uid: string;
  name: string;
  imageUrl: string | null;
  description: string | null;
  provider: string | null;
  externalId: string | null;
  rating: number | null;
  favorite: boolean;
  note: string;
  appearances: { mediaId: number; title: string; type: string; role: CharacterRole; firstAppearance: string | null; firstSort: number | null }[];
}
function withAppearances(db: ReturnType<typeof getDb>, rows: Row[]): Character[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const apps = all<{ character_id: number; media_id: number; title: string; type: string; role: CharacterRole; first_appearance: string | null; first_sort: number | null }>(
    db,
    `SELECT cr.character_id, cr.media_id, m.title, m.type, cr.role, cr.first_appearance, cr.first_sort FROM character_role cr JOIN media m ON m.id = cr.media_id WHERE cr.character_id IN (SELECT value FROM json_each(?)) ORDER BY m.year, m.title`,
    JSON.stringify(ids),
  );
  return rows.map((r) => {
    const c = camel(r) as unknown as Character & { createdAt?: string; updatedAt?: string };
    delete c.createdAt;
    delete c.updatedAt;
    return { ...c, favorite: Boolean(r.favorite), appearances: apps.filter((a) => a.character_id === r.id).map((a) => ({ mediaId: a.media_id, title: a.title, type: a.type, role: a.role, firstAppearance: a.first_appearance, firstSort: a.first_sort })) };
  });
}
export function listCharacters(opts: { mediaId?: number; favorites?: boolean; q?: string } = {}, db = getDb()): Character[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.mediaId) where.push(`c.id IN (SELECT character_id FROM character_role WHERE media_id = ?)`), args.push(opts.mediaId);
  if (opts.favorites) where.push(`c.favorite = 1`);
  if (opts.q) where.push(`c.name LIKE ?`), args.push(`%${opts.q}%`);
  return withAppearances(db, all(db, `SELECT c.* FROM character c ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY c.favorite DESC, c.rating IS NULL, c.rating DESC, c.name COLLATE NOCASE LIMIT 500`, ...args));
}
export function getCharacter(id: number, db = getDb()): Character {
  const r = one(db, `SELECT * FROM character WHERE id = ?`, id);
  if (!r) throw new RepoError("not_found", "That character no longer exists.");
  return withAppearances(db, [r])[0];
}
export function addCharacter(input: { name: string; imageUrl?: string | null; description?: string | null; mediaId?: number; role?: CharacterRole; firstAppearance?: string | null; firstSort?: number | null; provider?: string | null; externalId?: string | null }, db = getDb()): Character {
  const name = input.name.trim().slice(0, 200);
  if (!name) throw new RepoError("invalid", "Give the character a name.");
  const id = db.transaction(() => {
    let id = input.externalId ? (one<{ id: number }>(db, `SELECT id FROM character WHERE provider IS ? AND external_id = ?`, input.provider ?? null, input.externalId)?.id ?? null) : null;
    if (id == null)
      id = (db.prepare(`INSERT INTO character (uid, name, image_url, description, provider, external_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?) RETURNING id`).get(newUid(), name, input.imageUrl ?? null, input.description ?? null, input.provider ?? null, input.externalId ?? null, now(), now()) as { id: number }).id;
    if (input.mediaId) {
      mediaRef(db, input.mediaId);
      db.prepare(`INSERT OR IGNORE INTO character_role (character_id, media_id, role, first_appearance, first_sort, source) VALUES (?,?,?,?,?,?)`).run(id, input.mediaId, input.role ?? "supporting", input.firstAppearance ?? null, input.firstSort ?? null, input.provider ? "provider" : "manual");
    }
    audit(db, "add_character", "character", id, { name });
    return id;
  })();
  return getCharacter(id, db);
}
export function updateCharacter(id: number, patch: { name?: string; rating?: number | null; favorite?: boolean; note?: string; imageUrl?: string | null; description?: string | null }, db = getDb()): { before: Character; after: Character } {
  const before = getCharacter(id, db);
  const cols: Record<string, string> = { name: "name", rating: "rating", favorite: "favorite", note: "note", imageUrl: "image_url", description: "description" };
  const ent = Object.entries(patch).filter(([k]) => k in cols);
  if (patch.rating !== undefined) halfStar(patch.rating);
  if (ent.length) db.prepare(`UPDATE character SET ${ent.map(([k]) => `${cols[k]} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...ent.map(([k, v]) => (k === "favorite" ? (v ? 1 : 0) : v)), now(), id);
  return { before, after: getCharacter(id, db) };
}
export function setCharacterRole(characterId: number, mediaId: number, role: { role?: CharacterRole; firstAppearance?: string | null; firstSort?: number | null } | null, db = getDb()): Character {
  getCharacter(characterId, db);
  if (role == null) db.prepare(`DELETE FROM character_role WHERE character_id = ? AND media_id = ?`).run(characterId, mediaId);
  else {
    mediaRef(db, mediaId);
    db.prepare(`INSERT INTO character_role (character_id, media_id, role, first_appearance, first_sort, source) VALUES (?,?,?,?,?,'manual') ON CONFLICT(character_id, media_id) DO UPDATE SET role = COALESCE(?, role), first_appearance = excluded.first_appearance, first_sort = excluded.first_sort`).run(
      characterId, mediaId, role.role ?? "supporting", role.firstAppearance ?? null, role.firstSort ?? null, role.role ?? null,
    );
  }
  return getCharacter(characterId, db);
}
export function deleteCharacter(id: number, db = getDb()) {
  const r = deleteUndoable(db, "character", { id }, "character");
  audit(db, "delete_character", "character", id, null);
  return r;
}
/**
 * Spoiler safety (see src/lib/spoiler/shield.ts): a character whose first appearance is after
 * your contiguous progress is hidden. When the first appearance isn't known, only a protagonist
 * is shown on a title you haven't finished (conservative when uncertain).
 */
export function isSpoilerFor(c: Character, mediaId: number, progress: Progress | undefined, shield = true) {
  const a = c.appearances.find((x) => x.mediaId === mediaId);
  if (!a) return false;
  return shouldHide(progress, a.firstSort, { shield, harmless: a.role === "protagonist" }).hidden;
}
