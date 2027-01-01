import { getDb, type DB } from "../../db";
import { recordHistory } from "../../s5/history/record";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, halfStar, mediaRef, now, one } from "../../repo/eco/util";
import { leaderboard } from "../../intel/arena";
import { characterVisibility, loreVisible, revealPositions, shieldOn, type CharacterReveal } from "./reveal";
import { criteriaFor, scoresOf } from "./lab";

/**
 * Characters, deeper (Sprint 04): aliases, distinct versions, franchise, structured first
 * appearances, voices, relationships, lore affiliations, personal criteria and leaderboards.
 *
 * Everything personal here is OPINION (your ratings, scores and notes) and is labelled as such;
 * nothing is merged automatically — two characters with similar names stay two characters.
 */

export type Role = "protagonist" | "antagonist" | "supporting" | "minor" | "other";
const parseList = (s: unknown): string[] => {
  try {
    const v = JSON.parse(String(s ?? "[]"));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

/** Is this character's appearance on `mediaId` revealed (their role/first appearance there may be shown)? */
function revealedOn(v: CharacterReveal | undefined, mediaId: number): boolean {
  if (!v) return false;
  return v.appearances.find((a) => a.mediaId === mediaId)?.revealed ?? false;
}

export interface CharacterListItem {
  id: number;
  name: string;
  aliases: string[];
  versionLabel: string | null;
  imageUrl: string | null;
  rating: number | null;
  favorite: boolean;
  roles: Role[];
  titles: { mediaId: number; title: string; type: MediaType }[];
  hidden: boolean;
}

/** Paged, spoiler-safe list. Hidden characters are counted, never listed with details. */
export function listCharacterItems(
  opts: { q?: string; favorites?: boolean; role?: Role; kind?: MediaType; franchiseId?: number; page?: number; pageSize?: number; reveal?: boolean } = {},
  db: DB = getDb(),
): { items: CharacterListItem[]; total: number; hidden: number; page: number; pageSize: number } {
  const pageSize = Math.min(Math.max(opts.pageSize ?? 60, 1), 200);
  const page = Math.max(opts.page ?? 1, 1);
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.favorites) where.push(`c.favorite = 1`);
  // Role and format filters are applied AFTER the spoiler check, on revealed appearances only: a
  // role on a title you haven't reached ("antagonist" in the sequel) must not be probeable.
  if (opts.franchiseId)
    where.push(`(c.franchise_id = ? OR EXISTS (SELECT 1 FROM character_role r JOIN franchise_member fm ON fm.media_id = r.media_id WHERE r.character_id = c.id AND fm.franchise_id = ?))`), args.push(opts.franchiseId, opts.franchiseId);
  const rows = all<Record<string, unknown>>(db, `SELECT c.id, c.name, c.aliases, c.version_label, c.image_url, c.rating, c.favorite FROM character c ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY c.favorite DESC, c.rating IS NULL, c.rating DESC, c.name COLLATE NOCASE`, ...args);
  const vis = characterVisibility(rows.map((r) => Number(r.id)), db, opts.reveal ? false : shieldOn(db));
  const term = opts.q?.trim().toLowerCase() ?? "";
  // Search only ever matches what you're allowed to see (a hidden name can't be probed by searching).
  const visibleAll = rows.filter((r) => vis.get(Number(r.id))?.visible !== false);
  const hiddenRows = rows.length - visibleAll.length;
  // Appearances: for every visible character only when a role/format filter needs them, otherwise
  // just for the page being shown. Grouped by character (no per-character scans).
  type App = { character_id: number; media_id: number; title: string; type: MediaType; role: Role };
  const loadApps = (ids: number[]) => {
    const m = new Map<number, App[]>();
    if (!ids.length) return m;
    for (const x of all<App>(db, `SELECT r.character_id, r.media_id, m.title, m.type, r.role FROM character_role r JOIN media m ON m.id = r.media_id WHERE r.character_id IN (SELECT value FROM json_each(?)) ORDER BY m.year, m.title`, JSON.stringify(ids)))
      if (revealedOn(vis.get(x.character_id), x.media_id)) m.set(x.character_id, [...(m.get(x.character_id) ?? []), x]);
    return m;
  };
  const needAll = !!(opts.role || opts.kind);
  const byName = term ? visibleAll.filter((r) => String(r.name).toLowerCase().includes(term) || parseList(r.aliases).some((a) => a.toLowerCase().includes(term))) : visibleAll;
  let appMap = needAll ? loadApps(byName.map((r) => Number(r.id))) : new Map<number, App[]>();
  const appsOf = (id: number) => appMap.get(id) ?? [];
  const matched = needAll ? byName.filter((r) => (!opts.role || appsOf(Number(r.id)).some((x) => x.role === opts.role)) && (!opts.kind || appsOf(Number(r.id)).some((x) => x.type === opts.kind))) : byName;
  // With a role/format filter, hidden characters are counted without checking the filter (a count never names anyone).
  const hidden = hiddenRows;
  const slice = matched.slice((page - 1) * pageSize, page * pageSize);
  if (!needAll) appMap = loadApps(slice.map((r) => Number(r.id)));
  return {
    items: slice.map((r) => {
      const a = appsOf(Number(r.id));
      return {
        id: Number(r.id), name: String(r.name), aliases: parseList(r.aliases), versionLabel: (r.version_label as string) ?? null, imageUrl: (r.image_url as string) ?? null,
        rating: (r.rating as number) ?? null, favorite: Number(r.favorite) === 1, roles: [...new Set(a.map((x) => x.role))], titles: a.map((x) => ({ mediaId: x.media_id, title: x.title, type: x.type })), hidden: false,
      };
    }),
    total: matched.length,
    hidden,
    page,
    pageSize,
  };
}

export interface FirstAppearance {
  label: string | null;
  segmentId: number | null;
  segmentLabel: string | null;
  episodeId: number | null;
  episodeCode: string | null;
  unitId: number | null;
  unitLabel: string | null;
  certainty: string;
  continuity: string;
}
export interface Appearance {
  mediaId: number;
  title: string;
  type: MediaType;
  posterUrl: string | null;
  href: string;
  /** Omitted (null) on a title where the character isn't revealed yet (a later role is a spoiler). */
  role: Role | null;
  /** Omitted (null) when it would reveal something beyond your progress. */
  first: FirstAppearance | null;
  revealed: boolean;
}
export interface CharacterProfile {
  id: number;
  hidden: false;
  name: string;
  aliases: string[];
  imageUrl: string | null;
  description: string | null;
  versionLabel: string | null;
  versionOf: { id: number; name: string } | null;
  versions: { id: number; name: string; versionLabel: string | null }[];
  franchise: { id: number; name: string } | null;
  rating: number | null;
  favorite: boolean;
  note: string;
  appearances: Appearance[];
  voices: { person: string; language: string | null; mediaTitle: string }[];
  relations: { id: number; otherId: number; otherName: string; relation: string; mediaTitle: string | null; note: string }[];
  affiliations: { loreId: number; name: string; kind: string; relation: string }[];
  scores: { criterion: string; label: string; score: number | null; description: string }[];
  arena: { rating: number; rank: number; of: number; matches: number } | null;
  /** How many relations / affiliations were withheld by the Spoiler Shield. */
  withheld: number;
}
/** A withheld character: nothing about them — only which of your titles they're in (the page knows its own URL). */
export type CharacterView = CharacterProfile | { hidden: true; titles: { mediaId: number; title: string }[] };

export function characterProfile(id: number, opts: { reveal?: boolean } = {}, db: DB = getDb()): CharacterView {
  const c = one<Record<string, unknown>>(db, `SELECT * FROM character WHERE id = ?`, id);
  if (!c) throw new RepoError("not_found", "That character no longer exists.");
  const shield = opts.reveal ? false : shieldOn(db);
  const vis = characterVisibility([id], db, shield).get(id)!;
  const roleRows = all<Record<string, unknown>>(
    db,
    `SELECT r.*, m.title, m.type, m.poster_url, s.label AS seg_label, e.number AS ep_number, es.label AS ep_seg, u.kind AS unit_kind, u.number AS unit_number
       FROM character_role r JOIN media m ON m.id = r.media_id
       LEFT JOIN segment s ON s.id = r.first_segment_id
       LEFT JOIN episode e ON e.id = r.first_episode_id LEFT JOIN segment es ON es.id = e.segment_id
       LEFT JOIN reading_unit u ON u.id = r.first_unit_id
      WHERE r.character_id = ? ORDER BY m.year, m.title`,
    id,
  );
  if (!vis.visible) return { hidden: true, titles: roleRows.map((r) => ({ mediaId: Number(r.media_id), title: String(r.title) })) };
  const revByMedia = new Map(vis.appearances.map((a) => [a.mediaId, a.revealed]));
  const appearances: Appearance[] = roleRows.map((r) => {
    const revealed = revByMedia.get(Number(r.media_id)) ?? false;
    const hasFirst = r.first_appearance || r.first_segment_id || r.first_episode_id || r.first_unit_id;
    return {
      mediaId: Number(r.media_id), title: String(r.title), type: r.type as MediaType, posterUrl: (r.poster_url as string) ?? null,
      href: mediaHref({ id: Number(r.media_id), type: r.type as MediaType, title: String(r.title) }), role: revealed ? (r.role as Role) : null, revealed,
      first: revealed && hasFirst
        ? {
            label: (r.first_appearance as string) ?? null, segmentId: (r.first_segment_id as number) ?? null, segmentLabel: (r.seg_label as string) ?? null,
            episodeId: (r.first_episode_id as number) ?? null, episodeCode: r.ep_number != null ? `${r.ep_seg ?? ""} E${r.ep_number}`.trim() : null,
            unitId: (r.first_unit_id as number) ?? null, unitLabel: r.unit_number != null ? `${r.unit_kind} ${r.unit_number}` : null,
            certainty: String(r.first_certainty ?? "unknown"), continuity: String(r.continuity ?? "main"),
          }
        : null,
    };
  });
  let withheld = 0;
  // Relations: both the other character and the reveal point must be visible.
  const relRows = all<Record<string, unknown>>(
    db,
    `SELECT cr.id, cr.relation, cr.note, cr.media_id, cr.reveal_episode_id, cr.reveal_unit_id, o.id AS other_id, o.name AS other_name, m.title AS mtitle,
            COALESCE(cr.media_id, (SELECT s.media_id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = cr.reveal_episode_id), (SELECT media_id FROM reading_unit WHERE id = cr.reveal_unit_id)) AS rmid
       FROM character_relation cr JOIN character o ON o.id = CASE WHEN cr.character_id = ? THEN cr.other_id ELSE cr.character_id END
       LEFT JOIN media m ON m.id = cr.media_id
      WHERE cr.character_id = ? OR cr.other_id = ? ORDER BY cr.created_at`,
    id, id, id,
  );
  const otherVis = characterVisibility(relRows.map((r) => Number(r.other_id)), db, shield);
  const relRev = revealPositions(relRows.map((r) => ({ mediaId: Number(r.rmid ?? 0), episodeId: (r.reveal_episode_id as number) ?? null, unitId: (r.reveal_unit_id as number) ?? null })), db, shield);
  const relations = relRows.flatMap((r, i) => {
    const placed = r.reveal_episode_id != null || r.reveal_unit_id != null;
    const ok = otherVis.get(Number(r.other_id))?.visible !== false && (!placed || relRev[i]);
    if (!ok) {
      withheld++;
      return [];
    }
    return [{ id: Number(r.id), otherId: Number(r.other_id), otherName: String(r.other_name), relation: String(r.relation), mediaTitle: (r.mtitle as string) ?? null, note: String(r.note ?? "") }];
  });
  const loreRows = all<Record<string, unknown>>(
    db,
    `SELECT l.relation, l.reveal_episode_id AS lep, l.reveal_unit_id AS lunit, e.id, e.name, e.kind, e.reveal_media_id, e.reveal_episode_id, e.reveal_unit_id
       FROM lore_link l JOIN lore_entity e ON e.id = l.entity_id WHERE l.subject = 'character' AND l.subject_id = ? ORDER BY e.name`,
    id,
  );
  const entVis = loreVisible(loreRows, db, shield);
  const linkVis = loreVisible(loreRows.map((r) => ({ reveal_episode_id: r.lep, reveal_unit_id: r.lunit })), db, shield);
  const affiliations = loreRows.flatMap((r, i) => {
    if (!entVis[i] || !linkVis[i]) {
      withheld++;
      return [];
    }
    return [{ loreId: Number(r.id), name: String(r.name), kind: String(r.kind), relation: String(r.relation) }];
  });
  const versionOfId = (c.version_of as number) ?? null;
  const rootId = versionOfId ?? id;
  const versionRows = all<{ id: number; name: string; version_label: string | null }>(db, `SELECT id, name, version_label FROM character WHERE (version_of = ? OR id = ?) AND id <> ? ORDER BY name`, rootId, rootId, id);
  const versionVis = characterVisibility(versionRows.map((v) => v.id), db, shield);
  const versions = versionRows.filter((v) => versionVis.get(v.id)?.visible !== false).map((v) => ({ id: v.id, name: v.name, versionLabel: v.version_label }));
  const versionOf = versionOfId ? versions.find((v) => v.id === versionOfId) ?? null : null;
  const fr = c.franchise_id ? one<{ id: number; name: string }>(db, `SELECT id, name FROM franchise WHERE id = ?`, c.franchise_id) ?? null : null;
  // Voices only for titles where the character is revealed (a credit on a later title is a spoiler).
  const voices = all<{ person: string; language: string | null; mtitle: string; mid: number }>(db, `SELECT cr.person, cr.language, m.title AS mtitle, m.id AS mid FROM credit cr JOIN media m ON m.id = cr.media_id WHERE cr.character_id = ? AND cr.role = 'voice' ORDER BY cr.position, cr.id`, id)
    .filter((v) => !shield || revByMedia.get(v.mid) === true)
    .map((v) => ({ person: v.person, language: v.language, mediaTitle: v.mtitle }));
  const crit = criteriaFor("character", db);
  const sc = new Map(scoresOf("character", id, db).map((s) => [s.criterion, s.score]));
  const board = safeBoard(db);
  const pos = board.findIndex((b) => b.id === id);
  return {
    id, hidden: false, name: String(c.name), aliases: parseList(c.aliases), imageUrl: (c.image_url as string) ?? null, description: (c.description as string) ?? null,
    versionLabel: (c.version_label as string) ?? null, versionOf: versionOf ? { id: versionOf.id, name: versionOf.name } : null, versions, franchise: fr,
    rating: (c.rating as number) ?? null, favorite: Number(c.favorite) === 1, note: String(c.note ?? ""), appearances, voices, relations, affiliations,
    scores: crit.map((k) => ({ criterion: k.key, label: k.label, description: k.description, score: sc.get(k.key) ?? null })),
    arena: pos >= 0 ? { rating: board[pos].rating, rank: pos + 1, of: board.length, matches: board[pos].matches } : null,
    withheld,
  };
}

function safeBoard(db: DB): { id: number; rating: number; matches: number }[] {
  try {
    return leaderboard("character", "all", db).filter((s) => s.matches > 0).map((s) => ({ id: s.entityId, rating: s.rating, matches: s.matches }));
  } catch {
    return [];
  }
}

// ---- edits ----------------------------------------------------------------------------------

export interface CharacterExtras {
  aliases?: string[];
  versionLabel?: string | null;
  versionOf?: number | null;
  franchiseId?: number | null;
}
export function updateCharacterExtras(id: number, patch: CharacterExtras, db: DB = getDb()): { before: CharacterExtras; after: CharacterExtras } {
  const get = (): CharacterExtras => {
    const r = one<Record<string, unknown>>(db, `SELECT aliases, version_label, version_of, franchise_id FROM character WHERE id = ?`, id);
    if (!r) throw new RepoError("not_found", "That character no longer exists.");
    return { aliases: parseList(r.aliases), versionLabel: (r.version_label as string) ?? null, versionOf: (r.version_of as number) ?? null, franchiseId: (r.franchise_id as number) ?? null };
  };
  const before = get();
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.aliases) {
    const clean = [...new Set(patch.aliases.map((a) => a.trim().slice(0, 120)).filter(Boolean))].slice(0, 30);
    sets.push("aliases = ?"), args.push(JSON.stringify(clean));
  }
  if (patch.versionLabel !== undefined) sets.push("version_label = ?"), args.push(patch.versionLabel?.trim().slice(0, 80) || null);
  if (patch.versionOf !== undefined) {
    if (patch.versionOf === id) throw new RepoError("invalid", "A character can't be a version of itself.");
    if (patch.versionOf != null) {
      const t = one<{ version_of: number | null }>(db, `SELECT version_of FROM character WHERE id = ?`, patch.versionOf);
      if (!t) throw new RepoError("not_found", "That character no longer exists.");
      if (t.version_of === id) throw new RepoError("invalid", "That would make a loop of versions.");
    }
    sets.push("version_of = ?"), args.push(patch.versionOf);
  }
  if (patch.franchiseId !== undefined) {
    if (patch.franchiseId != null && !one(db, `SELECT 1 FROM franchise WHERE id = ?`, patch.franchiseId)) throw new RepoError("not_found", "That franchise no longer exists.");
    sets.push("franchise_id = ?"), args.push(patch.franchiseId);
  }
  if (sets.length) {
    db.prepare(`UPDATE character SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, now(), id);
    audit(db, "character_extras", "character", id, Object.keys(patch));
  }
  return { before, after: get() };
}

export interface FirstInput {
  segmentId?: number | null;
  episodeId?: number | null;
  unitId?: number | null;
  label?: string | null;
  certainty?: "exact" | "approximate" | "unknown";
  continuity?: string;
}
/**
 * Set a structured first appearance for one title. Also keeps the older numeric position in step
 * (so older screens agree), but only when an episode or unit is given. Returns the previous
 * values for an exact undo.
 */
export function setFirstAppearance(characterId: number, mediaId: number, f: FirstInput, db: DB = getDb()) {
  const row = one<Record<string, unknown>>(db, `SELECT first_appearance, first_sort, first_segment_id, first_episode_id, first_unit_id, first_certainty, continuity FROM character_role WHERE character_id = ? AND media_id = ?`, characterId, mediaId);
  if (!row) throw new RepoError("not_found", "Add the character to that title first.");
  mediaRef(db, mediaId);
  const belongs = (sql: string, v: number | null | undefined, what: string) => {
    if (v != null && !one(db, sql, v, mediaId)) throw new RepoError("invalid", `That ${what} isn't part of this title.`);
  };
  belongs(`SELECT 1 FROM segment WHERE id = ? AND media_id = ?`, f.segmentId, "season");
  belongs(`SELECT 1 FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s.media_id = ?`, f.episodeId, "episode");
  belongs(`SELECT 1 FROM reading_unit WHERE id = ? AND media_id = ?`, f.unitId, "chapter");
  let sort = row.first_sort as number | null;
  if (f.episodeId) {
    const p = one<{ n: number; main: number }>(db, `SELECT (SELECT COUNT(*) FROM episode e2 JOIN segment s2 ON s2.id = e2.segment_id, episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s2.media_id = s.media_id AND s2.kind IN ('season','cour') AND (s2.position < s.position OR (s2.position = s.position AND e2.number <= e.number))) AS n, (SELECT s.kind IN ('season','cour') FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?) AS main`, f.episodeId, f.episodeId);
    sort = p && p.main ? p.n : null;
  } else if (f.unitId) sort = one<{ k: number }>(db, `SELECT sort_key k FROM reading_unit WHERE id = ?`, f.unitId)?.k ?? null;
  const before = { ...row };
  db.prepare(`UPDATE character_role SET first_appearance = ?, first_sort = ?, first_segment_id = ?, first_episode_id = ?, first_unit_id = ?, first_certainty = ?, continuity = ? WHERE character_id = ? AND media_id = ?`).run(
    f.label !== undefined ? f.label?.trim().slice(0, 100) || null : row.first_appearance, sort, f.segmentId ?? null, f.episodeId ?? null, f.unitId ?? null,
    f.certainty ?? (f.episodeId || f.unitId ? "exact" : "unknown"), (f.continuity ?? String(row.continuity ?? "main")).slice(0, 60) || "main", characterId, mediaId,
  );
  audit(db, "character_first", "character", characterId, { mediaId });
  return { before };
}
export function restoreFirstAppearance(characterId: number, mediaId: number, b: Record<string, unknown>, db: DB = getDb()) {
  db.prepare(`UPDATE character_role SET first_appearance = ?, first_sort = ?, first_segment_id = ?, first_episode_id = ?, first_unit_id = ?, first_certainty = ?, continuity = ? WHERE character_id = ? AND media_id = ?`).run(
    b.first_appearance ?? null, b.first_sort ?? null, b.first_segment_id ?? null, b.first_episode_id ?? null, b.first_unit_id ?? null, b.first_certainty ?? "unknown", b.continuity ?? "main", characterId, mediaId,
  );
  return { ok: true };
}

export function addRelation(input: { characterId: number; otherId: number; relation: string; mediaId?: number | null; revealEpisodeId?: number | null; revealUnitId?: number | null; note?: string }, db: DB = getDb()) {
  if (input.characterId === input.otherId) throw new RepoError("invalid", "Pick another character.");
  for (const cid of [input.characterId, input.otherId]) if (!one(db, `SELECT 1 FROM character WHERE id = ?`, cid)) throw new RepoError("not_found", "That character no longer exists.");
  const rel = input.relation.trim().slice(0, 60);
  if (!rel) throw new RepoError("invalid", "Describe the relationship (e.g. rival, mentor).");
  if (input.mediaId) mediaRef(db, input.mediaId);
  const r = db.prepare(`INSERT INTO character_relation (character_id, other_id, relation, media_id, reveal_episode_id, reveal_unit_id, note, created_at) VALUES (?,?,?,?,?,?,?,?) RETURNING id`).get(
    input.characterId, input.otherId, rel, input.mediaId ?? null, input.revealEpisodeId ?? null, input.revealUnitId ?? null, (input.note ?? "").slice(0, 2000), now(),
  ) as { id: number };
  return { id: r.id };
}
export const removeRelation = (id: number, db: DB = getDb()) => deleteUndoable(db, "character_relation", { id }, "character relationship");

/** Rate a character on one of your criteria (opinion). null clears it. History is appended. */
export { setSubjectScores as setCharacterScores } from "./lab";

// ---- leaderboards --------------------------------------------------------------------------

export const LEADERBOARDS = [
  { key: "all", label: "All-time", blurb: "Your overall rating, then your Arena record" },
  { key: "protagonists", label: "Protagonists", blurb: "Characters you marked as protagonists" },
  { key: "antagonists", label: "Antagonists", blurb: "Characters you marked as antagonists" },
  { key: "supporting", label: "Supporting", blurb: "Supporting characters" },
  { key: "villains", label: "Villains", blurb: "Antagonists, by your 'Antagonist effectiveness' score" },
  { key: "designs", label: "Designs", blurb: "By your 'Design' score" },
  { key: "development", label: "Development", blurb: "By your 'Development' score" },
  { key: "powers", label: "Powers", blurb: "By your 'Powers & abilities' score" },
] as const;
export type BoardKey = (typeof LEADERBOARDS)[number]["key"];

export interface BoardRow {
  rank: number;
  id: number;
  name: string;
  imageUrl: string | null;
  sub: string | null;
  /** The value ranked on (a personal rating/score, 0.5–5), or null when only the Arena ranks it. */
  value: number | null;
  arena: number | null;
}

/**
 * Personal leaderboards. Sorted by your own value (rating or criterion score), then your Arena
 * rating, then name. Only characters you may see are included; nothing here is a canon fact.
 */
export function characterLeaderboard(key: BoardKey, opts: { franchiseId?: number; limit?: number } = {}, db: DB = getDb()): BoardRow[] {
  const limit = Math.min(opts.limit ?? 50, 200);
  const crit: Partial<Record<BoardKey, string>> = { villains: "char_antagonist", designs: "char_design", development: "char_development", powers: "char_powers" };
  const role: Partial<Record<BoardKey, Role>> = { protagonists: "protagonist", antagonists: "antagonist", supporting: "supporting", villains: "antagonist" };
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.franchiseId)
    where.push(`(c.franchise_id = ? OR EXISTS (SELECT 1 FROM character_role r JOIN franchise_member fm ON fm.media_id = r.media_id WHERE r.character_id = c.id AND fm.franchise_id = ?))`), args.push(opts.franchiseId, opts.franchiseId);
  const value = crit[key] ? `(SELECT score FROM subject_score WHERE subject = 'character' AND subject_id = c.id AND criterion = '${crit[key]}')` : `c.rating`;
  if (crit[key]) where.push(`${value} IS NOT NULL`);
  const rows = all<Record<string, unknown>>(
    db,
    `SELECT c.id, c.name, c.image_url, ${value} AS v FROM character c ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`,
    ...args,
  );
  const arena = new Map(safeBoard(db).map((b) => [b.id, b.rating]));
  const vis = characterVisibility(rows.map((r) => Number(r.id)), db);
  // Roles and the subtitle title come from revealed appearances only (a role board never lists
  // someone for a role they only have on a title you haven't reached).
  const apps = rows.length
    ? all<{ character_id: number; media_id: number; title: string; role: Role }>(db, `SELECT r.character_id, r.media_id, m.title, r.role FROM character_role r JOIN media m ON m.id = r.media_id WHERE r.character_id IN (SELECT value FROM json_each(?)) ORDER BY m.year, m.title`, JSON.stringify(rows.map((r) => Number(r.id)))).filter((x) => revealedOn(vis.get(x.character_id), x.media_id))
    : [];
  return rows
    .filter((r) => vis.get(Number(r.id))?.visible !== false && (r.v != null || arena.has(Number(r.id))))
    .filter((r) => !role[key] || apps.some((x) => x.character_id === Number(r.id) && x.role === role[key]))
    .map((r) => ({ id: Number(r.id), name: String(r.name), imageUrl: (r.image_url as string) ?? null, sub: apps.find((x) => x.character_id === Number(r.id))?.title ?? null, value: (r.v as number) ?? null, arena: arena.get(Number(r.id)) ?? null }))
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || (b.arena ?? -1) - (a.arena ?? -1) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((r, i) => ({ rank: i + 1, ...r }));
}

export function characterRating(id: number, rating: number | null, db: DB = getDb()) {
  halfStar(rating);
  const b = one<{ rating: number | null }>(db, `SELECT rating FROM character WHERE id = ?`, id);
  if (!b) throw new RepoError("not_found", "That character no longer exists.");
  db.prepare(`UPDATE character SET rating = ?, updated_at = ? WHERE id = ?`).run(rating, now(), id);
  db.prepare(`INSERT INTO rating_history (subject, subject_id, criterion, score, context, recorded_at) VALUES ('character', ?, NULL, ?, 'update', ?)`).run(id, rating, now());
  if (b.rating !== rating) recordHistory({ kind: "character_rated", subject: "character", subjectId: id, before: { rating: b.rating }, after: { rating } }, db);
  return { before: b.rating, after: rating };
}

// ---- first-appearance picker helpers (no full episode lists sent to the browser) ----------------

export function firstAppearanceOptions(mediaId: number, db: DB = getDb()) {
  mediaRef(db, mediaId);
  const segments = all<{ id: number; label: string; kind: string; episodes: number }>(db, `SELECT s.id, s.label, s.kind, (SELECT COUNT(*) FROM episode e WHERE e.segment_id = s.id) AS episodes FROM segment s WHERE s.media_id = ? ORDER BY s.position, s.id LIMIT 500`, mediaId);
  const units = all<{ kind: string; n: number }>(db, `SELECT kind, COUNT(*) n FROM reading_unit WHERE media_id = ? GROUP BY kind`, mediaId);
  return { segments, units };
}
/** Resolve "season X, episode N" / "chapter N" to ids, then set the first appearance. */
export function setFirstAppearanceBy(characterId: number, mediaId: number, i: { segmentId?: number | null; episodeNumber?: number | null; unitKind?: string | null; unitNumber?: string | null; label?: string | null; certainty?: "exact" | "approximate" | "unknown"; continuity?: string }, db: DB = getDb()) {
  let episodeId: number | null = null;
  let unitId: number | null = null;
  if (i.segmentId && i.episodeNumber != null) {
    episodeId = one<{ id: number }>(db, `SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.id = ? AND s.media_id = ? AND e.number = ?`, i.segmentId, mediaId, i.episodeNumber)?.id ?? null;
    if (!episodeId) throw new RepoError("invalid", "That episode isn't in this season. (If episodes are missing, set a label instead.)");
  }
  if (i.unitNumber) {
    unitId = one<{ id: number }>(db, `SELECT id FROM reading_unit WHERE media_id = ? AND number = ? ${i.unitKind ? "AND kind = ?" : ""} ORDER BY sort_key LIMIT 1`, mediaId, i.unitNumber, ...(i.unitKind ? [i.unitKind] : []))?.id ?? null;
    if (!unitId) throw new RepoError("invalid", "That chapter isn't in this title.");
  }
  return setFirstAppearance(characterId, mediaId, { segmentId: i.segmentId ?? null, episodeId, unitId, label: i.label, certainty: i.certainty, continuity: i.continuity }, db);
}

/** Change only the role on one title (leaves every first-appearance value exactly as it is). */
export function setRoleOnly(characterId: number, mediaId: number, role: Role, db: DB = getDb()) {
  const b = one<{ role: Role }>(db, `SELECT role FROM character_role WHERE character_id = ? AND media_id = ?`, characterId, mediaId);
  if (!b) throw new RepoError("not_found", "Add the character to that title first.");
  db.prepare(`UPDATE character_role SET role = ? WHERE character_id = ? AND media_id = ?`).run(role, characterId, mediaId);
  return { before: b.role };
}
