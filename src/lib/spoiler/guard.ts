import { getDb, type DB } from "../db";
import type { PositionRef } from "../s4/contracts";
import { progressFor, shouldHide, type Progress } from "./shield";
import { getSettings } from "../repo/eco/prefs";

/**
 * SERVER-SIDE reveal guard (Sprint 04). Every API response and server-rendered component that could
 * carry spoiler data must ask this first and OMIT withheld data (never send it and hide it in CSS).
 *
 * Contract (stable): isRevealed(ref) → true only when the position is known and within your
 * contiguous progress for that exact title/continuity, or the title is fully completed (not an
 * airing show past your last watched episode). Unknown → false. A null ref (no position) → true only
 * when the caller states the data carries no spoiler (`noSpoilerWithoutPosition`).
 *
 * The owner's Spoiler Shield setting is honoured: with the shield off, everything is revealed.
 * Pass `{ shield: true }` to force the check (tests, exports for other apps).
 */
export interface GuardOpts {
  noSpoilerWithoutPosition?: boolean;
  /** Override the Spoiler Shield setting. */
  shield?: boolean;
  certainty?: "exact" | "approximate" | "unknown" | null;
}

export function isRevealed(ref: PositionRef | null, opts: GuardOpts = {}, db: DB = getDb()): boolean {
  return revealMany([ref], opts, db)[0];
}

/** A resolved position: index/sort key within a continuity, or a directly watched special. */
export interface ResolvedPosition {
  pos: number | null;
  continuity: string;
  /** Positioned in a non-main segment (special, OVA, movie): revealed only once that part is watched. */
  offMain?: { watched: boolean };
}

export function shieldOn(db: DB = getDb()): boolean {
  try {
    return getSettings(db).spoilerShield !== false;
  } catch {
    return true;
  }
}

export function revealMany(refs: (PositionRef | null)[], opts: GuardOpts = {}, db: DB = getDb()): boolean[] {
  const shield = opts.shield ?? shieldOn(db);
  if (!shield) return refs.map(() => true);
  const prog = progressFor(refs.filter((r): r is PositionRef => !!r).map((r) => r.mediaId), db);
  const resolve = resolver(db);
  return refs.map((r) => {
    if (!r) return !!opts.noSpoilerWithoutPosition;
    const p = prog.get(r.mediaId);
    const at = resolve(r);
    return decide(p, at, r.continuity ?? null, opts.certainty ?? null);
  });
}

function decide(p: Progress | undefined, at: ResolvedPosition | null, continuity: string | null, certainty: GuardOpts["certainty"]) {
  if (p?.revealAll) return true;
  if (!at) return false;
  if (at.offMain) return at.offMain.watched;
  // NULL / '' / 'main' all mean the title's main continuity (existing data has NULL).
  const c = continuity?.trim();
  const cont = c && c !== "main" ? c : at.continuity;
  return !shouldHide(p, at.pos, { shield: true, continuity: cont, certainty }).hidden;
}

/** Resolve structured references (episode, segment, unit, story part) to positions. */
export function resolver(db: DB = getDb()) {
  const epInfo = db.prepare(`SELECT e.id, e.number, s.id AS sid, s.media_id AS mid, s.kind, s.position FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?`);
  const epIndex = db.prepare(
    `SELECT COUNT(*) AS n FROM episode e2 JOIN segment s2 ON s2.id = e2.segment_id
      WHERE s2.media_id = ? AND s2.kind IN ('season','cour') AND (s2.position < ? OR (s2.position = ? AND (s2.id < ? OR (s2.id = ? AND (e2.number < ? OR (e2.number = ? AND e2.id <= ?))))))`,
  );
  const watched = db.prepare(`SELECT 1 FROM episode_assessment WHERE episode_id = ? AND state <> 'unwatched'`);
  const firstEp = db.prepare(`SELECT id FROM episode WHERE segment_id = ? ORDER BY number, id LIMIT 1`);
  const unit = db.prepare(`SELECT id, media_id AS mid, sort_key AS sk, COALESCE(NULLIF(TRIM(continuity), ''), 'main') AS cont FROM reading_unit WHERE id = ?`);
  const contCounts = db.prepare(`SELECT COALESCE(NULLIF(TRIM(continuity), ''), 'main') AS cont, COUNT(*) AS n FROM reading_unit WHERE media_id = ? AND kind IN ('chapter','issue','part') GROUP BY 1`);
  const partStart = db.prepare(`SELECT from_episode_id AS ep, from_unit_id AS un FROM story_part_range WHERE part_id = ? ORDER BY position, id LIMIT 1`);
  const mainCont = new Map<number, string>();
  const mainOf = (mid: number) => {
    if (!mainCont.has(mid)) {
      const rows = contCounts.all(mid) as { cont: string; n: number }[];
      mainCont.set(mid, rows.some((r) => r.cont === "main") ? "main" : (rows.sort((a, b) => b.n - a.n)[0]?.cont ?? "main"));
    }
    return mainCont.get(mid)!;
  };
  const byEpisode = (id: number): ResolvedPosition | null => {
    const e = epInfo.get(id) as { id: number; number: number; sid: number; mid: number; kind: string; position: number } | undefined;
    if (!e) return null;
    if (e.kind !== "season" && e.kind !== "cour") return { pos: null, continuity: "main", offMain: { watched: Boolean(watched.get(id)) } };
    const n = (epIndex.get(e.mid, e.position, e.position, e.sid, e.sid, e.number, e.number, e.id) as { n: number }).n;
    return { pos: n || null, continuity: "main" };
  };
  const byUnit = (id: number): ResolvedPosition | null => {
    const u = unit.get(id) as { id: number; mid: number; sk: number; cont: string } | undefined;
    if (!u) return null;
    return { pos: u.sk, continuity: u.cont === mainOf(u.mid) ? "main" : u.cont };
  };
  return (r: PositionRef): ResolvedPosition | null => {
    if (r.episodeId) return byEpisode(r.episodeId);
    if (r.unitId) return byUnit(r.unitId);
    if (r.segmentId) {
      const f = firstEp.get(r.segmentId) as { id: number } | undefined;
      return f ? byEpisode(f.id) : null;
    }
    if (r.partId) {
      try {
        const s = partStart.get(r.partId) as { ep: number | null; un: number | null } | undefined;
        if (s?.ep) return byEpisode(s.ep);
        if (s?.un) return byUnit(s.un);
      } catch {
        /* story parts not available in older schemas */
      }
      return null;
    }
    return null;
  };
}

/**
 * Keep only the items that may be shown. `toRef` maps an item to its position (null = no
 * position: dropped unless `noSpoilerWithoutPosition`). Use it before sending lists to the client.
 */
export function filterRevealed<T>(items: T[], toRef: (item: T) => PositionRef | null, opts: GuardOpts = {}, db: DB = getDb()): T[] {
  const ok = revealMany(items.map(toRef), opts, db);
  return items.filter((_, i) => ok[i]);
}

/** Split into shown items and a count of withheld ones (for "N hidden until you reach them"). */
export function partitionRevealed<T>(items: T[], toRef: (item: T) => PositionRef | null, opts: GuardOpts = {}, db: DB = getDb()): { shown: T[]; hidden: number } {
  const ok = revealMany(items.map(toRef), opts, db);
  return { shown: items.filter((_, i) => ok[i]), hidden: ok.filter((x) => !x).length };
}

/** A character's role on a title, as stored (structured first appearance, or the legacy number). */
export interface RoleRow {
  media_id: number;
  first_sort: number | null;
  first_segment_id?: number | null;
  first_episode_id?: number | null;
  first_unit_id?: number | null;
  first_certainty?: string | null;
  continuity?: string | null;
}

/**
 * Is a character revealed on a title? Structured references win; the legacy `first_sort` number is
 * the fallback. No position → hidden unless the title is fully completed. Roles are never "safe".
 */
export function rolesRevealed(rows: RoleRow[], opts: { shield?: boolean } = {}, db: DB = getDb()): boolean[] {
  const shield = opts.shield ?? shieldOn(db);
  if (!shield) return rows.map(() => true);
  const prog = progressFor(rows.map((r) => r.media_id), db);
  const resolve = resolver(db);
  return rows.map((r) => {
    const p = prog.get(r.media_id);
    if (p?.revealAll) return true;
    const structured = r.first_episode_id || r.first_unit_id || r.first_segment_id;
    const certainty = r.first_certainty === "approximate" ? "approximate" : "exact";
    if (structured) {
      const at = resolve({ mediaId: r.media_id, episodeId: r.first_episode_id, unitId: r.first_unit_id, segmentId: r.first_segment_id });
      return decide(p, at, r.continuity ?? null, certainty);
    }
    return !shouldHide(p, r.first_sort, { shield: true, continuity: r.continuity, certainty }).hidden;
  });
}

/** Role rows for (character, media) pairs with every first-appearance column (older schemas tolerated). */
export function roleRowsFor(pairs: { characterId: number; mediaId: number }[], db: DB = getDb()): Map<string, RoleRow> {
  const out = new Map<string, RoleRow>();
  if (!pairs.length) return out;
  const hasNew = Boolean(db.prepare(`SELECT 1 FROM pragma_table_info('character_role') WHERE name = 'first_episode_id'`).get());
  const cols = hasNew ? `, first_segment_id, first_episode_id, first_unit_id, first_certainty, continuity` : "";
  const rows = db
    .prepare(`SELECT character_id, media_id, first_sort${cols} FROM character_role WHERE character_id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify([...new Set(pairs.map((p) => p.characterId))])) as (RoleRow & { character_id: number })[];
  for (const r of rows) out.set(`${r.character_id}:${r.media_id}`, r);
  return out;
}

/**
 * Is this character safe to show anywhere (search, assistant, arena)? Visible if revealed on at
 * least one of their titles. A character with no titles is your own entry: shown.
 */
export function charactersRevealed(ids: number[], opts: { shield?: boolean } = {}, db: DB = getDb()): Map<number, boolean> {
  const out = new Map<number, boolean>();
  const uniq = [...new Set(ids)];
  if (!uniq.length) return out;
  const rows = db.prepare(`SELECT character_id, media_id FROM character_role WHERE character_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(uniq)) as { character_id: number; media_id: number }[];
  const roles = roleRowsFor(rows.map((r) => ({ characterId: r.character_id, mediaId: r.media_id })), db);
  const list = rows.map((r) => roles.get(`${r.character_id}:${r.media_id}`)!);
  const ok = rolesRevealed(list, opts, db);
  for (const id of uniq) out.set(id, !rows.some((r) => r.character_id === id));
  rows.forEach((r, i) => {
    if (ok[i]) out.set(r.character_id, true);
  });
  return out;
}
