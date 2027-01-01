import path from "node:path";
import { dataDir, getDb, snapshotSync, type DB } from "../db";
import { normalizeTitle } from "../domain/text";
import { baseTitle } from "../domain/animeSeasons";
import type { MediaType, ReviewSource } from "../domain/types";
import { audit } from "./audit";
import { mergeEntries, sameFormatFamily, type MergeReport } from "./safeMerge";

/**
 * The same film or show imported twice (e.g. once from Letterboxd, once from IMDb).
 * Matched by IMDb or TMDB id, or by the same title and year. Merging keeps one entry,
 * preferring Letterboxd, then your own, then IMDb's, and folds the others into it without
 * losing anything (see safeMerge.ts).
 *
 * A group is `certain` only when every link in it is a shared identifier (IMDb id, TMDB id,
 * Letterboxd URL). Groups joined by name and year are only suggestions: they are never merged
 * automatically, because two different films can share a title and a year.
 */

export interface DuplicateGroup {
  certain: boolean;
  keep: { id: number; title: string; year: number | null; source: ReviewSource; rating: number | null };
  remove: { id: number; title: string; year: number | null; source: ReviewSource; rating: number | null }[];
}

const RANK: Record<ReviewSource, number> = { letterboxd: 0, manual: 1, backup: 2, imdb: 3 };

interface Row {
  id: number;
  type: MediaType;
  title: string;
  original_title: string | null;
  year: number | null;
  imdb_id: string | null;
  tmdb_id: number | null;
  mal_id: number | null;
  anilist_id: number | null;
  letterboxd_url: string | null;
  source: ReviewSource | null;
  rating: number | null;
  body: string | null;
}

/** "Godzilla Minus One", "Godzilla: Minus One" and "Godzilla — Minus One" are one title. */
const key = (t: string | null) => (t ? normalizeTitle(t.replace(/^(the|a|an)\s+/i, "")) : "");

export function findDuplicates(db = getDb()): DuplicateGroup[] {
  const rows = db
    .prepare(
      `SELECT m.id, m.type, m.title, m.original_title, m.year, m.imdb_id, m.tmdb_id, m.mal_id, m.anilist_id, m.letterboxd_url, r.source, r.rating, r.body
       FROM media m LEFT JOIN review r ON r.media_id = m.id ORDER BY m.id`,
    )
    .all() as Row[];
  // Union-find over the ways two entries can be "the same title".
  const parent = new Map(rows.map((r) => [r.id, r.id]));
  const find = (x: number): number => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
  // IMDb ids each group already holds: two different IMDb ids are two different titles, whatever the name.
  const imdbOf = new Map(rows.map((r) => [r.id, new Set(r.imdb_id ? [r.imdb_id] : [])]));
  const weak = new Set<number>(); // groups joined at least once by name rather than by id
  const typeOf = new Map(rows.map((r) => [r.id, r.type as string]));
  const join = (a: number, b: number, byId = false) => {
    // A book and its film, a manga and its anime: related works, never duplicates.
    if (!sameFormatFamily(typeOf.get(a)!, typeOf.get(b)!)) return;
    const [ra, rb] = [find(a), find(b)];
    if (ra === rb) {
      if (!byId) weak.add(ra);
      return;
    }
    const [ia, ib] = [imdbOf.get(ra)!, imdbOf.get(rb)!];
    if (!byId && ia.size && ib.size && ![...ia].some((x) => ib.has(x))) return;
    parent.set(ra, rb);
    imdbOf.set(rb, new Set([...ia, ...ib]));
    if (!byId || weak.has(ra)) weak.add(rb);
  };
  const seen = new Map<string, number>();
  const link = (k: string | null, id: number, byId = false) => {
    if (!k) return;
    const other = seen.get(k);
    if (other != null) join(id, other, byId);
    else seen.set(k, id);
  };
  // A movie can match an anime film, a show can match an anime series, but a movie never matches a show.
  // Games, books, manga and comics only ever match their own kind.
  const families: Record<string, string[]> = { movie: ["film"], tv: ["series"], anime: ["film", "series"], game: ["game"], book: ["book"], manga: ["manga"], comic: ["comic"] };
  for (const r of rows) {
    link(r.imdb_id ? `imdb:${r.imdb_id}` : null, r.id, true);
    // TMDB numbers movies and shows separately, so only compare within the same kind.
    if (r.tmdb_id && r.type !== "anime") link(`tmdb:${r.type}:${r.tmdb_id}`, r.id, true);
    if (r.letterboxd_url) link(`lb:${r.letterboxd_url.replace(/\/+$/, "").toLowerCase()}`, r.id, true);
  }
  // Same name (English or original) and a year at most one apart: Letterboxd and IMDb sometimes
  // disagree on the year by one (festival vs. release). An entry with no year matches a lone namesake.
  const byName = new Map<string, Row[]>();
  for (const r of rows)
    for (const f of families[r.type] ?? [r.type])
      for (const t of new Set([key(r.title), key(r.original_title)]))
        if (t) byName.set(`${f}:${t}`, [...(byName.get(`${f}:${t}`) ?? []), r]);
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    const dated = list.filter((r) => r.year != null);
    for (let i = 0; i < dated.length; i++)
      for (let j = i + 1; j < dated.length; j++) if (Math.abs(dated[i].year! - dated[j].year!) <= 1) join(dated[i].id, dated[j].id);
    const groupsHere = new Set(dated.map((r) => find(r.id)));
    if (groupsHere.size <= 1) for (const r of list) if (r.year == null) join(r.id, (dated[0] ?? list.find((x) => x.id !== r.id))!.id);
  }
  // Anime added once from TMDB/TVmaze ("Sentenced to Be a Hero") and once from MAL/AniList with
  // its full title ("Sentenced to Be a Hero: The Prison Records of Hero Penal Unit 9004"): same
  // name before the subtitle, same year (±1), and one of them has no MAL/AniList id at all.
  const anime = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.type !== "anime") continue;
    for (const t of new Set([r.title, r.original_title].map((x) => (x ? baseTitle(x) : "")))) if (t.length >= 3) anime.set(t, [...(anime.get(t) ?? []), r]);
  }
  const noIds = (r: Row) => !r.mal_id && !r.anilist_id;
  for (const list of anime.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i], list[j]];
        if (a.year == null || b.year == null || Math.abs(a.year - b.year) > 1) continue;
        if (noIds(a) !== noIds(b)) join(a.id, b.id);
      }
  const groups = new Map<number, Row[]>();
  for (const r of rows) groups.set(find(r.id), [...(groups.get(find(r.id)) ?? []), r]);
  const view = (r: Row) => ({ id: r.id, title: r.title, year: r.year, source: (r.source ?? "manual") as ReviewSource, rating: r.rating });
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => {
      const sorted = [...g].sort((a, b) => RANK[(a.source ?? "manual") as ReviewSource] - RANK[(b.source ?? "manual") as ReviewSource] || a.id - b.id);
      return { certain: !weak.has(find(g[0].id)), keep: view(sorted[0]), remove: sorted.slice(1).map(view) };
    });
}

/**
 * Merge duplicate groups (a database snapshot is saved first). By default only `certain`
 * groups; pass `groups` to merge specific ones you've reviewed.
 */
export function mergeDuplicates(
  db = getDb(),
  opts: { onlyCertain?: boolean; groups?: { keepId: number; removeIds: number[] }[] } = {},
): { groups: number; removed: number; conflicts: number; backup: string | null; reports: MergeReport[] } {
  const plan =
    opts.groups ??
    findDuplicates(db)
      .filter((g) => !opts.onlyCertain || g.certain)
      .map((g) => ({ keepId: g.keep.id, removeIds: g.remove.map((r) => r.id) }));
  if (!plan.length) return { groups: 0, removed: 0, conflicts: 0, backup: null, reports: [] };
  const backup = snapshotSync(db, process.env.DATABASE_FILE || path.join(dataDir(), "watch.db"), "before-merging-duplicates");
  const reports: MergeReport[] = [];
  db.transaction(() => {
    for (const g of plan) for (const id of g.removeIds) reports.push(mergeEntries(db, g.keepId, id, "duplicate"));
    audit(db, "merge_duplicates", "library", null, { groups: plan.length, removed: reports.length });
  })();
  return { groups: plan.length, removed: reports.length, conflicts: reports.reduce((n, r) => n + r.conflicts.length, 0), backup: backup && path.basename(backup), reports };
}

/**
 * Background/after-import merging: only groups that share an identifier, never name-only
 * matches, and only when the data freeze is lifted (callers check dataFreezeActive()).
 */
export function autoMergeDuplicates(db = getDb()): number {
  try {
    const r = mergeDuplicates(db, { onlyCertain: true });
    if (r.removed) console.log(`[duplicates] merged ${r.removed} duplicate entr${r.removed === 1 ? "y" : "ies"} (${r.conflicts} conflicts kept for review; backup: ${r.backup ?? "none"})`);
    return r.removed;
  } catch (e) {
    console.error("[duplicates] automatic merge failed:", e);
    return 0;
  }
}
