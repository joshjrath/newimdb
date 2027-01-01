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
    return positionRevealed(prog.get(r.mediaId), resolve(r), r.continuity ?? null, opts.certainty ?? null);
  });
}

/**
 * THE rule, for one resolved position (exported so helpers that already hold a `Progress` — the
 * anime area's RevealCtx — use exactly this decision instead of re-implementing it):
 *  - a reference that can't be placed (deleted episode, no episode list) → hidden, always;
 *  - specials / OVAs / films outside the main run → only once you watched that episode;
 *  - a fully revealed title (completed, everything released, tracking consistent) → shown;
 *  - otherwise the contiguous frontier of that title and continuity decides (shield.shouldHide),
 *    with one step of margin for approximate positions and none at all for unknown ones.
 */
export function positionRevealed(p: Progress | undefined, at: ResolvedPosition | null, continuity: string | null = null, certainty: GuardOpts["certainty"] = null): boolean {
  if (!at) return false;
  if (at.offMain) return at.offMain.watched;
  if (p?.revealAll) return true;
  // NULL / '' / 'main' all mean the title's main continuity (existing data has NULL).
  const c = continuity?.trim();
  const cont = c && c !== "main" ? c : at.continuity;
  return !shouldHide(p, at.pos, { shield: true, continuity: cont, certainty }).hidden;
}

/**
 * An item's OWN details (an episode's title and synopsis, a chapter's title): shown when its
 * position is revealed, or when you watched/read that exact item (out of order included — you've
 * seen it). "Skipped" doesn't count. Nothing else positioned there (characters, moments, lore)
 * gets this exemption: out-of-order watching never unlocks anything but the item itself.
 */
export function ownDetailsRevealed(positionIsRevealed: boolean, seenExactly: boolean): boolean {
  return seenExactly || positionIsRevealed;
}

/** Episode details for the browser (see ownDetailsRevealed). `state` is the episode's assessment state. */
export function episodeDetailsRevealed(mediaId: number, episodes: { id: number; state: string | null | undefined }[], opts: GuardOpts = {}, db: DB = getDb()): boolean[] {
  const shield = opts.shield ?? shieldOn(db);
  if (!shield) return episodes.map(() => true);
  const pos = revealMany(episodes.map((e) => ({ mediaId, episodeId: e.id })), { shield: true }, db);
  return episodes.map((e, i) => ownDetailsRevealed(pos[i], e.state === "watched"));
}

/** Certainty as stored on a structured first appearance ('exact' unless it says otherwise). */
export function certaintyOf(s: string | null | undefined): "exact" | "approximate" | "unknown" {
  return s === "approximate" ? "approximate" : s === "unknown" ? "unknown" : "exact";
}

/**
 * Main-run positions (1-based) of every episode of a title: seasons/cours in order, then episode
 * number. Specials, OVAs and films have no position. One query per title.
 */
export function episodePositions(mediaId: number, db: DB = getDb()): Map<number, number> {
  const rows = db
    .prepare(
      `SELECT e.id, ROW_NUMBER() OVER (ORDER BY s.position, s.id, e.number, e.id) AS pos
         FROM episode e JOIN segment s ON s.id = e.segment_id
        WHERE s.media_id = ? AND s.kind IN ('season','cour')`,
    )
    .all(mediaId) as { id: number; pos: number }[];
  return new Map(rows.map((r) => [r.id, r.pos]));
}

/** Resolve structured references (episode, segment, unit, story part) to positions. */
export function resolver(db: DB = getDb()) {
  const epInfo = db.prepare(`SELECT e.id, s.media_id AS mid, s.kind FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?`);
  const watched = db.prepare(`SELECT 1 FROM episode_assessment WHERE episode_id = ? AND state = 'watched'`);
  // A whole season/cour as a reference ("somewhere in season 2"): placed at its LAST episode, so
  // nothing is revealed before you've watched all of it (an uncertain position waits longest).
  const lastEp = db.prepare(`SELECT id FROM episode WHERE segment_id = ? ORDER BY number DESC, id DESC LIMIT 1`);
  const unit = db.prepare(`SELECT id, media_id AS mid, sort_key AS sk, COALESCE(NULLIF(TRIM(continuity), ''), 'main') AS cont FROM reading_unit WHERE id = ?`);
  const contCounts = db.prepare(`SELECT COALESCE(NULLIF(TRIM(continuity), ''), 'main') AS cont, COUNT(*) AS n FROM reading_unit WHERE media_id = ? AND kind IN ('chapter','issue','part') GROUP BY 1`);
  const partStart = db.prepare(`SELECT from_episode_id AS ep, from_unit_id AS un FROM story_part_range WHERE part_id = ? ORDER BY position, id LIMIT 1`);
  const mainCont = new Map<number, string>();
  const positions = new Map<number, Map<number, number>>();
  const mainOf = (mid: number) => {
    if (!mainCont.has(mid)) {
      const rows = contCounts.all(mid) as { cont: string; n: number }[];
      mainCont.set(mid, rows.some((r) => r.cont === "main") ? "main" : (rows.sort((a, b) => b.n - a.n)[0]?.cont ?? "main"));
    }
    return mainCont.get(mid)!;
  };
  const posOf = (mid: number, id: number) => {
    if (!positions.has(mid)) positions.set(mid, episodePositions(mid, db));
    return positions.get(mid)!.get(id) ?? null;
  };
  const byEpisode = (id: number): ResolvedPosition | null => {
    const e = epInfo.get(id) as { id: number; mid: number; kind: string } | undefined;
    if (!e) return null;
    if (e.kind !== "season" && e.kind !== "cour") return { pos: null, continuity: "main", offMain: { watched: Boolean(watched.get(id)) } };
    return { pos: posOf(e.mid, e.id), continuity: "main" };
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
      const f = lastEp.get(r.segmentId) as { id: number } | undefined;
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
 * Anything placed on a title, in whatever form the record has it: a structured reference
 * (episode / unit / segment / story part) wins; otherwise a legacy number (character_role.first_sort,
 * arc.first_ep) in the title's main order; otherwise nothing (no position).
 */
export interface PositionInput {
  mediaId: number;
  episodeId?: number | null;
  unitId?: number | null;
  segmentId?: number | null;
  partId?: number | null;
  /** Legacy numeric position in the main order. */
  sort?: number | null;
  continuity?: string | null;
  /** Certainty of a STRUCTURED reference (legacy numbers are read as recorded). */
  certainty?: "exact" | "approximate" | "unknown" | null;
}

/**
 * The single batch decision for positioned things. No position at all → shown only when the
 * title is fully revealed. A legacy number in a non-main continuity → hidden (it can't be placed
 * reliably). Protagonists and other roles are never assumed safe.
 */
export function positionsRevealed(items: PositionInput[], opts: { shield?: boolean; progress?: Map<number, Progress> } = {}, db: DB = getDb()): boolean[] {
  const shield = opts.shield ?? shieldOn(db);
  if (!shield) return items.map(() => true);
  const prog = opts.progress ?? progressFor(items.map((i) => i.mediaId), db);
  const resolve = resolver(db);
  const partCertainty = storyPartCertainty(db);
  return items.map((i) => {
    const p = prog.get(i.mediaId);
    if (i.episodeId || i.unitId || i.segmentId || i.partId) {
      const at = resolve({ mediaId: i.mediaId, episodeId: i.episodeId, unitId: i.unitId, segmentId: i.segmentId, partId: i.partId });
      // A story part (arc/saga) placed with approximate or unknown certainty is treated as such,
      // whatever the caller assumed: the less certain of the two wins.
      const c = i.partId && !i.episodeId && !i.unitId && !i.segmentId ? lessCertain(i.certainty ?? "exact", partCertainty(i.partId)) : (i.certainty ?? "exact");
      return positionRevealed(p, at, i.continuity ?? null, c);
    }
    if (i.sort != null) {
      const c = i.continuity?.trim();
      if (c && c !== "main") return Boolean(p?.revealAll);
      return !shouldHide(p, i.sort, { shield: true, certainty: i.certainty === "approximate" ? "approximate" : "exact" }).hidden;
    }
    return Boolean(p?.revealAll);
  });
}

const RANK = { exact: 0, approximate: 1, unknown: 2 } as const;
/** The less certain of two certainties. */
export function lessCertain(a: "exact" | "approximate" | "unknown", b: "exact" | "approximate" | "unknown") {
  return RANK[a] >= RANK[b] ? a : b;
}
/** story_part.certainty by id (memoised per call; 'exact' when the column or row is missing). */
function storyPartCertainty(db: DB) {
  const memo = new Map<number, "exact" | "approximate" | "unknown">();
  return (id: number) => {
    if (!memo.has(id)) {
      let c: string | undefined;
      try {
        c = (db.prepare(`SELECT certainty FROM story_part WHERE id = ?`).get(id) as { certainty: string } | undefined)?.certainty;
      } catch {
        c = undefined;
      }
      memo.set(id, certaintyOf(c));
    }
    return memo.get(id)!;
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
export function rolesRevealed(rows: RoleRow[], opts: { shield?: boolean; progress?: Map<number, Progress> } = {}, db: DB = getDb()): boolean[] {
  return positionsRevealed(rows.map(roleInput), opts, db);
}

/** A stored role row as a PositionInput (structured first appearance, else the legacy number). */
export function roleInput(r: RoleRow): PositionInput {
  return {
    mediaId: r.media_id, episodeId: r.first_episode_id ?? null, unitId: r.first_unit_id ?? null, segmentId: r.first_segment_id ?? null,
    sort: r.first_sort, continuity: r.continuity ?? null, certainty: certaintyOf(r.first_certainty),
  };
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
