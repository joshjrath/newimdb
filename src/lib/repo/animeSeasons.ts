import { getDb, nowIso, type DB } from "../db";
import { mediaHref } from "../domain/links";
import { anilistRelations, anilistSeason, jikanSeasonScores, type AniRelation, type SeasonAnime } from "../providers/anime";
import { baseTitle, courLabelOf, seriesKey, seasonFor, seasonLabel, shiftSeason, type LibraryRef, type SeasonEntry, type SeasonKey, type SeasonState, type SeasonView } from "../domain/animeSeasons";
import { cacheGet, cacheSet } from "./calendar";
import { findAnimeOnImdb, type AnimeImdbQuery } from "../imdb/datasets";
import { createMedia, findByProviderIds } from "./media";
import { foldIntoSeries } from "./franchise";
import { fetchDetails } from "../providers";
import { kindForAnimeType } from "../providers/anime";
import type { ProviderDetails } from "../providers/types";
import { defaultSegmentLabel } from "../domain/types";

/**
 * The anime season chart (previous, current and next season), matched against your list
 * cour by cour: a new cour of something you watch shows as that, not as a fresh pick, and
 * your own MyAnimeList-style score (the one your anime list shows) sits on every card.
 */

const HOUR = 3_600_000;

export interface SeasonSource {
  season: typeof anilistSeason;
  relations: typeof anilistRelations;
  malScores: typeof jikanSeasonScores;
  imdb?: typeof findAnimeOnImdb;
}
const LIVE: SeasonSource = { season: anilistSeason, relations: anilistRelations, malScores: jikanSeasonScores, imdb: findAnimeOnImdb };

interface RawSeason {
  anime: SeasonAnime[];
  mal: [number, { score: number | null; members: number }][];
  /** AniList id → its relations, for earlier cours that aren't in this season. */
  ancestors: [number, { idMal: number | null; relations: AniRelation[] }][];
}

const UP = new Set(["PREQUEL", "PARENT"]);
/**
 * AniList's PARENT means "belongs to" for a movie, OVA or special, but for a TV show it marks a
 * spin-off (Vigilantes → My Hero Academia), which is its own show. So PARENT only counts as part
 * of the series for the side formats; PREQUEL always does.
 */
const SIDE_FORMATS = new Set(["MOVIE", "OVA", "SPECIAL", "MUSIC", "TV_SHORT"]);
const partOf = (format: string | null | undefined) => (r: AniRelation) => r.type === "PREQUEL" || (r.type === "PARENT" && SIDE_FORMATS.has(format ?? ""));
const seriesUp = (relations: AniRelation[], format: string | null | undefined) =>
  relations.find((r) => r.type === "PREQUEL") ?? relations.find(partOf(format));

/** Fetch (or reuse) one season: the chart, MAL scores, and the chain of earlier cours behind each show. */
async function rawSeason(k: SeasonKey, src: SeasonSource, db: DB, now: Date): Promise<RawSeason & { fetchedAt: string }> {
  const key = `anime-season:${k.season}:${k.year}`;
  const cur = seasonFor(now);
  const past = k.year * 4 + ["WINTER", "SPRING", "SUMMER", "FALL"].indexOf(k.season) < cur.year * 4 + ["WINTER", "SPRING", "SUMMER", "FALL"].indexOf(cur.season);
  const hit = cacheGet<RawSeason>(key, (past ? 72 : 12) * HOUR, db);
  if (hit) {
    const at = (db.prepare(`SELECT fetched_at FROM release_cache WHERE key = ?`).get(key) as { fetched_at: string }).fetched_at;
    return { ...hit, fetchedAt: at };
  }
  const anime = await src.season(k.season, k.year);
  let mal = new Map<number, { score: number | null; members: number }>();
  try {
    mal = await src.malScores(k.season, k.year);
  } catch {
    /* scores are a bonus; the chart still works */
  }
  // Walk back through prequels/parents (up to 4 steps) so a third cour finds the first.
  const known = new Map<number, { idMal: number | null; relations: AniRelation[] }>(anime.map((a) => [a.id, { idMal: a.idMal, relations: a.relations }]));
  let frontier = anime.flatMap((a) => a.relations.filter((r) => UP.has(r.type)).map((r) => r.id));
  for (let hop = 0; hop < 4 && frontier.length; hop++) {
    const todo = [...new Set(frontier)].filter((id) => !known.has(id)).slice(0, 300);
    if (!todo.length) break;
    let got = new Map<number, { idMal: number | null; relations: AniRelation[] }>();
    try {
      got = await src.relations(todo);
    } catch {
      break;
    }
    for (const [id, v] of got) known.set(id, v);
    frontier = [...got.values()].flatMap((v) => v.relations.filter((r) => UP.has(r.type)).map((r) => r.id));
  }
  const inSeason = new Set(anime.map((a) => a.id));
  const raw: RawSeason = { anime, mal: [...mal], ancestors: [...known].filter(([id]) => !inSeason.has(id)) };
  cacheSet(key, raw, db);
  return { ...raw, fetchedAt: nowIso() };
}

interface LibRow {
  id: number;
  title: string;
  original_title: string | null;
  mal_id: number | null;
  anilist_id: number | null;
  status: string | null;
  auto: number;
  imdb_id: string | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
  year: number | null;
}

type SegRow = { id: number; media_id: number; provider: string | null; provider_ref: string | null; label: string; season_number: number | null; first_air: string | null; total: number; watched: number };

/** Your anime, indexed by MAL id, AniList id and base title (including each cour inside a series). */
export function libraryIndex(db: DB) {
  const rows = db.prepare(`SELECT m.id, m.title, m.original_title, m.year, m.mal_id, m.anilist_id, r.status, m.imdb_id, m.imdb_rating, m.imdb_votes,
    (m.tvmaze_id IS NOT NULL OR m.tmdb_id IS NOT NULL OR m.imdb_id IS NOT NULL) AS auto FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type = 'anime'`).all() as LibRow[];
  const progress = new Map<number, { watched: number; total: number }>();
  for (const p of db
    .prepare(
      `SELECT s.media_id, COUNT(e.id) total, COALESCE(SUM(a.state = 'watched'), 0) watched FROM segment s JOIN episode e ON e.segment_id = s.id
       LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id IN (SELECT id FROM media WHERE type = 'anime') GROUP BY s.media_id`,
    )
    .all() as { media_id: number; total: number; watched: number }[])
    progress.set(p.media_id, p);
  const allSegs = db
    .prepare(
      `SELECT s.id, s.media_id, s.provider, s.provider_ref, s.label, s.season_number,
              MIN(CASE WHEN e.air_date GLOB '[0-9][0-9][0-9][0-9]-*' THEN e.air_date END) first_air,
              COUNT(e.id) total, COALESCE(SUM(a.state = 'watched'), 0) watched
       FROM segment s LEFT JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
       WHERE s.media_id IN (SELECT id FROM media WHERE type = 'anime') GROUP BY s.id`,
    )
    .all() as SegRow[];
  const segs = allSegs.filter((s) => (s.provider === "jikan" || s.provider === "anilist") && s.provider_ref);
  const segsOf = new Map<number, SegRow[]>();
  for (const s of allSegs) segsOf.set(s.media_id, [...(segsOf.get(s.media_id) ?? []), s]);

  const byId = new Map(rows.map((r) => [r.id, r]));
  const mal = new Map<number, { mediaId: number; seg?: (typeof segs)[number] }>();
  const ani = new Map<number, { mediaId: number; seg?: (typeof segs)[number] }>();
  for (const r of rows) {
    if (r.mal_id) mal.set(r.mal_id, { mediaId: r.id });
    if (r.anilist_id) ani.set(r.anilist_id, { mediaId: r.id });
  }
  for (const s of segs) {
    const n = Number(s.provider_ref!.split(":")[0]);
    if (!Number.isFinite(n)) continue;
    // a cour inside a series beats the series' own id (it's more exact)
    (s.provider === "jikan" ? mal : ani).set(n, { mediaId: s.media_id, seg: s });
  }
  // keyed with the subtitle kept, so a spin-off ("…: Vigilantes") never matches the main show
  const titles = new Map<string, number>();
  const bases = new Map<string, LibRow[]>();
  for (const r of rows)
    for (const t of [r.title, r.original_title]) {
      if (t && seriesKey(t).length >= 3) titles.set(seriesKey(t), r.id);
      const b = t ? baseTitle(t) : "";
      if (b.length >= 3 && !bases.get(b)?.includes(r)) bases.set(b, [...(bases.get(b) ?? []), r]);
    }
  /**
   * Find a show you added some other way (TMDB, TVmaze, IMDb import), which has no MAL/AniList id:
   * the same full title first, then — only for a show that isn't a spin-off — the title without its
   * subtitle and a year within one ("Sentenced to Be a Hero" ↔ "Sentenced to Be a Hero: The Prison
   * Records of Hero Penal Unit 9004"). Shows that carry a different MAL/AniList id never match.
   */
  const byTitle = (names: (string | null | undefined)[], ids: { mal?: number | null; ani?: number | null }, year: number | null, allowBase: boolean): number | undefined => {
    const clash = (r: LibRow) => (ids.mal && r.mal_id && r.mal_id !== ids.mal) || (ids.ani && r.anilist_id && r.anilist_id !== ids.ani);
    for (const t of names) {
      const id = t ? titles.get(seriesKey(t)) : undefined;
      if (id && !clash(byId.get(id)!)) return id;
    }
    if (!allowBase) return undefined;
    for (const t of names) {
      const list = (t ? bases.get(baseTitle(t)) : undefined)?.filter((r) => !clash(r) && (year == null || r.year == null || Math.abs(r.year - year) <= 1));
      if (list?.length === 1) return list[0].id;
    }
    return undefined;
  };

  const ref = (hit: { mediaId: number; seg?: SegRow }): LibraryRef => {
    const r = byId.get(hit.mediaId)!;
    const p = progress.get(r.id) ?? { watched: 0, total: 0 };
    return {
      mediaId: r.id,
      href: mediaHref({ id: r.id, type: "anime", title: r.title }),
      title: r.title,
      status: r.status,
      watched: p.watched,
      total: p.total,
      segmentLabel: hit.seg?.label ?? null,
      segmentWatched: hit.seg ? hit.seg.watched : null,
      segmentTotal: hit.seg ? hit.seg.total : null,
      autoSync: Boolean(r.auto),
      imdbId: r.imdb_id,
      imdbRating: r.imdb_rating,
      imdbVotes: r.imdb_votes,
    };
  };
  /**
   * A season already in the series (added by the automatic episode check, say) that this cour
   * is: same start (within three weeks), or the same season number.
   */
  const sameCour = (mediaId: number, startDate: string | null, label: string | null): SegRow | undefined => {
    const list = segsOf.get(mediaId) ?? [];
    if (startDate) {
      const t = Date.parse(startDate);
      const hit = list.find((s) => s.first_air && Math.abs(Date.parse(s.first_air) - t) <= 21 * 86_400_000);
      if (hit) return hit;
    }
    const n = label ? /^Season (\d+)$/.exec(label)?.[1] : undefined;
    return n ? list.find((s) => s.season_number === Number(n) && s.total > 0) : undefined;
  };
  return { mal, ani, titles, byTitle, ref, byId, sameCour };
}

function stateForOwn(m: LibraryRef): SeasonState {
  if (m.segmentLabel != null && m.segmentTotal) {
    // this cour is a part of a series you have: judge by that cour's episodes
    if (m.segmentWatched! >= m.segmentTotal) return "seen";
    if (m.segmentWatched! > 0) return "continue";
    // an unstarted cour after parts you've watched is the new cour; otherwise go by the show
    if (m.watched > 0 || m.status === "completed") return m.status === "dropped" ? "dropped" : "sequel";
  }
  switch (m.status) {
    case "watching":
    case "on_hold":
      return "continue";
    case "completed":
      return "seen";
    case "dropped":
      return "dropped";
    case "plan":
      return "planned";
    default:
      return m.watched > 0 ? "continue" : "planned";
  }
}

/** One season, matched against your list. */
export async function getAnimeSeason(k: SeasonKey, opts: { src?: SeasonSource; now?: Date } = {}, db = getDb()): Promise<SeasonView> {
  const now = opts.now ?? new Date();
  let raw: RawSeason & { fetchedAt: string };
  try {
    raw = await rawSeason(k, opts.src ?? LIVE, db, now);
  } catch (e) {
    const stale = cacheGet<RawSeason>(`anime-season:${k.season}:${k.year}`, 365 * 24 * HOUR, db);
    if (!stale) return { key: k, label: seasonLabel(k), fetchedAt: null, entries: [], error: `Couldn't load this season from AniList (${(e as Error).message}).` };
    raw = { ...stale, fetchedAt: "" };
  }
  const mal = new Map(raw.mal);
  const rel = new Map(raw.ancestors);
  for (const a of raw.anime) rel.set(a.id, { idMal: a.idMal, relations: a.relations });
  const lib = libraryIndex(db);

  const entries: SeasonEntry[] = raw.anime.map((a) => {
    const own = (a.idMal ? lib.mal.get(a.idMal) : undefined) ?? lib.ani.get(a.id);
    let state: SeasonState = "new";
    let mine: LibraryRef | null = null;
    const prequel = seriesUp(a.relations, a.format);
    const spinoff = prequel ? undefined : a.relations.find((r) => r.type === "PARENT");
    if (own) {
      mine = lib.ref(own);
      state = stateForOwn(mine);
    } else {
      // walk up through earlier cours until one is on your list
      const seen = new Set<number>([a.id]);
      let queue = a.relations.filter(partOf(a.format));
      for (let hop = 0; hop < 5 && queue.length && !mine; hop++) {
        const next: AniRelation[] = [];
        for (const r of queue) {
          if (seen.has(r.id)) continue;
          seen.add(r.id);
          const hit = (r.idMal ? lib.mal.get(r.idMal) : undefined) ?? lib.ani.get(r.id);
          if (hit) {
            mine = lib.ref(hit);
            break;
          }
          next.push(...(rel.get(r.id)?.relations.filter(partOf(r.format)) ?? []));
        }
        queue = next;
      }
      // last resort: the same show by name (added from TMDB/TVmaze, so it has no MAL/AniList id)
      let sameShow = false;
      if (!mine) {
        const year = a.startDate ? Number(a.startDate.slice(0, 4)) : null;
        const id = prequel
          ? lib.byTitle([a.title, a.romaji, a.native, prequel.title], {}, null, false)
          : lib.byTitle([a.title, a.romaji, a.native], { mal: a.idMal, ani: a.id }, year, !spinoff);
        if (id) {
          if (prequel) mine = lib.ref({ mediaId: id });
          else {
            // it's this very show, not a later season of it
            mine = lib.ref({ mediaId: id });
            state = stateForOwn(mine);
            sameShow = true;
          }
        }
      }
      if (mine && !sameShow) {
        const label = prequel ? (courLabelOf(a.title) ?? courLabelOf(a.romaji ?? "")) : null;
        const seg = lib.sameCour(mine.mediaId, a.startDate, label);
        if (seg) {
          // already in the series: judge it like any cour you have
          mine = lib.ref({ mediaId: mine.mediaId, seg });
          state = stateForOwn(mine);
        } else state = mine.status === "dropped" ? "sequel_dropped" : "sequel";
      }
    }
    const m = a.idMal ? mal.get(a.idMal) : undefined;
    return {
      id: a.id,
      idMal: a.idMal,
      title: a.title,
      romaji: a.romaji,
      coverUrl: a.coverUrl,
      color: a.color,
      format: a.format,
      episodes: a.episodes,
      duration: a.duration,
      status: a.status,
      startDate: a.startDate,
      averageScore: a.averageScore,
      popularity: a.popularity,
      genres: a.genres,
      studios: a.studios,
      source: a.source,
      description: a.description,
      nextEpisode: a.nextEpisode && Date.parse(a.nextEpisode.airingAt) > now.getTime() ? a.nextEpisode : null,
      siteUrl: a.siteUrl,
      malScore: m?.score ?? null,
      malMembers: m?.members ?? null,
      imdbRating: null,
      imdbVotes: null,
      imdbId: null,
      imdbScope: null,
      courLabel: prequel ? (courLabelOf(a.title) ?? courLabelOf(a.romaji ?? "") ?? (a.format === "MOVIE" ? "Movie" : "Sequel")) : null,
      prequelTitle: prequel?.title ?? null,
      spinoffOf: spinoff?.title ?? null,
      state,
      mine,
    };
  });
  const imdbPending = attachImdb(k, raw.anime, entries, opts.src ?? LIVE, db);
  const progress = imdbPending ? imdbProgressFor(k) : null;
  return { key: k, label: seasonLabel(k), fetchedAt: raw.fetchedAt || null, entries, ...(imdbPending ? { imdbPending, ...(progress ? { imdbProgress: progress } : {}) } : {}) };
}

/** Previous, current and next season around a date. */
export function seasonsAround(now = new Date()): SeasonKey[] {
  const cur = seasonFor(now);
  return [shiftSeason(cur, -1), cur, shiftSeason(cur, 1)];
}

export interface AddSeasonInput {
  anilistId: number;
  malId?: number | null;
  title: string;
  coverUrl?: string | null;
  description?: string | null;
  genres?: string[];
  startDate?: string | null;
  episodes?: number | null;
  format?: string | null;
  intoMediaId?: number | null;
  romaji?: string | null;
  native?: string | null;
  /** A spin-off of another show: never matched to that show by name. */
  spinoff?: boolean;
}

/**
 * Add a show from the season chart. Uses MyAnimeList (then AniList) for the full entry
 * with episodes; if that's unreachable, what the chart already knows is enough. A new
 * cour of a series you have is folded into it as the next season.
 */
export async function addSeasonAnime(b: AddSeasonInput, deps: { details?: typeof fetchDetails } = {}, db = getDb()): Promise<{ mediaId: number; href: string; folded: boolean }> {
  const details = deps.details ?? fetchDetails;
  let mediaId = findByProviderIds("anime", { malId: b.malId ?? undefined, anilistId: b.anilistId }, db);
  if (!mediaId && !b.intoMediaId) {
    // Already in your list under another source (no MAL/AniList id)? Use that, and remember the ids.
    const year = b.startDate ? Number(b.startDate.slice(0, 4)) : null;
    const same = libraryIndex(db).byTitle([b.title, b.romaji, b.native], { mal: b.malId, ani: b.anilistId }, year, !b.spinoff);
    if (same) {
      db.prepare(`UPDATE media SET mal_id = COALESCE(mal_id, ?), anilist_id = COALESCE(anilist_id, ?), version = version + 1 WHERE id = ?`).run(b.malId ?? null, b.anilistId, same);
      mediaId = same;
    }
  }
  if (!mediaId) {
    let d: ProviderDetails | null = null;
    for (const [p, id] of [["jikan", b.malId], ["anilist", b.anilistId]] as const) {
      if (!id || d) continue;
      try {
        d = await details("anime", p, String(id));
      } catch {
        d = null;
      }
    }
    const kind = kindForAnimeType(b.format === "TV_SHORT" ? "TV" : b.format);
    const count = Math.max(b.episodes ?? 0, kind === "movie" ? 1 : 0);
    mediaId = createMedia(
      {
        type: "anime",
        metadata: { ...(d?.metadata ?? { title: b.title, year: b.startDate ? Number(b.startDate.slice(0, 4)) : null, releaseDate: b.startDate ?? null, overview: b.description ?? null, posterUrl: b.coverUrl ?? null, genres: b.genres ?? [] }), malId: b.malId ?? d?.metadata.malId ?? null, anilistId: b.anilistId },
        review: { status: "plan", visibility: "private" },
        segments: d?.segments ?? (count ? [{ kind, label: defaultSegmentLabel(kind, { season: kind === "season" ? 1 : null }), seasonNumber: kind === "season" ? 1 : null, courNumber: null, episodeCount: count, provider: "anilist", providerRef: String(b.anilistId) }] : []),
      },
      { source: "manual" },
      db,
    ).id;
  }
  let folded = false;
  if (b.intoMediaId && b.intoMediaId !== mediaId && db.prepare(`SELECT 1 FROM media WHERE id = ? AND type = 'anime'`).get(b.intoMediaId)) {
    foldIntoSeries(mediaId, b.intoMediaId, db);
    mediaId = b.intoMediaId;
    folded = true;
  }
  const m = db.prepare(`SELECT id, title FROM media WHERE id = ?`).get(mediaId) as { id: number; title: string };
  return { mediaId, href: mediaHref({ id: m.id, type: "anime", title: m.title }), folded };
}

/* ---------------- IMDb scores ---------------- */

type ImdbHit = { imdbId: string; rating: number | null; votes: number };
const imdbQueue = ((globalThis as unknown as { __animeImdbQueue?: { current: Promise<unknown> } }).__animeImdbQueue ??= { current: Promise.resolve() });
const imdbJobs = (globalThis as unknown as { __animeImdb?: Map<string, Promise<void>> }).__animeImdb ??= new Map();
(globalThis as unknown as { __animeImdb?: Map<string, Promise<void>> }).__animeImdb = imdbJobs;

const imdbProgress = (globalThis as unknown as { __animeImdbProgress?: Map<string, { stage: string; fraction: number | null }> }).__animeImdbProgress ??= new Map();
(globalThis as unknown as { __animeImdbProgress?: Map<string, { stage: string; fraction: number | null }> }).__animeImdbProgress = imdbProgress;

/** How far along a season's IMDb lookup is, while it runs. */
export const imdbProgressFor = (k: SeasonKey) => imdbProgress.get(`anime-imdb2:${k.season}:${k.year}`) ?? null;

/** For tests: wait for a season's IMDb lookup to finish. */
export const imdbJobFor = (k: SeasonKey) => imdbJobs.get(`anime-imdb2:${k.season}:${k.year}`);

/**
 * IMDb scores for a season. Shows in your library use their own IMDb entry; the rest are
 * matched on IMDb by title (in the background, cached for three days). Returns true while
 * the lookup is still running.
 */
function attachImdb(k: SeasonKey, anime: SeasonAnime[], entries: SeasonEntry[], src: SeasonSource, db: DB): boolean {
  const key = `anime-imdb2:${k.season}:${k.year}`;
  const found = cacheGet<[number, ImdbHit][]>(key, 72 * HOUR, db);
  const hits = new Map(found ?? []);
  for (const e of entries) {
    const own = e.mine?.imdbRating != null ? e.mine : null;
    const hit = own ? { imdbId: own.imdbId!, rating: own.imdbRating, votes: own.imdbVotes ?? 0 } : hits.get(e.id);
    if (!hit) continue;
    e.imdbId = hit.imdbId;
    e.imdbRating = hit.rating;
    e.imdbVotes = hit.votes;
    // IMDb has one entry for most anime: a later season shows the whole show's score
    e.imdbScope = e.courLabel || (own && own.title.toLowerCase() !== e.title.toLowerCase()) ? "series" : "this";
  }
  if (found || !src.imdb || cacheGet<boolean>(`${key}:failed`, HOUR, db)) return false;
  if (!imdbJobs.has(key)) {
    const queries: AnimeImdbQuery[] = anime.map((a) => {
      const year = a.startDate ? Number(a.startDate.slice(0, 4)) : k.year;
      const pre = seriesUp(a.relations, a.format);
      const sequel = Boolean(pre);
      const titles = [a.title, a.romaji, a.native].filter((t): t is string => Boolean(t));
      // a later season is listed under its show's name on IMDb; keep subtitles so a spin-off
      // ("My Hero Academia: Vigilantes") never borrows the main show's score
      if (sequel) for (const t of [...titles]) titles.push(seriesKey(t));
      if (pre?.title) titles.push(pre.title, seriesKey(pre.title));
      return { key: a.id, titles, year, movie: a.format === "MOVIE", sequel };
    });
    // One lookup at a time (picking several seasons at once would otherwise read IMDb's files in parallel)
    const queued = imdbJobs.size > 0;
    imdbProgress.set(key, { stage: queued ? "Waiting for another season's lookup to finish" : "Starting", fraction: queued ? null : 0 });
    const before = imdbQueue.current;
    const job = before
      .then(() => src.imdb!(queries, { onProgress: (p) => imdbProgress.set(key, p) }))
      .then((m) => cacheSet(key, [...m], db))
      .catch(() => cacheSet(`${key}:failed`, true, db)) // unreachable: try again in an hour, not on every visit
      .finally(() => {
        imdbJobs.delete(key);
        imdbProgress.delete(key);
      });
    imdbJobs.set(key, job);
    imdbQueue.current = job.catch(() => undefined);
  }
  return true;
}
