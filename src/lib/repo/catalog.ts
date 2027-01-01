import { getDb, nowIso, type DB } from "../db";
import { catalogByIds, catalogByMalIds, catalogPage, type CatalogEntry } from "../providers/anilistCatalog";

/**
 * The local anime catalogue behind Discover. Filled in the background from AniList: the most
 * popular few thousand titles plus everything in your library, refreshed weekly. Pages and
 * scoring read only from here, so Discover is instant and works when AniList is slow.
 */

const TARGET_PAGES = 120; // 25 a page → the ~3,000 most popular anime
const WEEK = 7 * 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PAUSE = () => Number(process.env.ANILIST_PAUSE_MS ?? 2100); // ~30 a minute

const json = <T,>(s: string | null, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};

interface Row {
  anilist_id: number;
  mal_id: number | null;
  title: string;
  romaji: string | null;
  native: string | null;
  format: string | null;
  status: string | null;
  season: string | null;
  year: number | null;
  episodes: number | null;
  duration: number | null;
  source: string | null;
  score: number | null;
  popularity: number;
  genres: string;
  tags: string;
  studios: string;
  relations: string;
  recs: string;
  cover: string | null;
  banner: string | null;
  color: string | null;
  description: string | null;
  adult: number;
}

const fromRow = (r: Row): CatalogEntry => ({
  anilistId: r.anilist_id,
  malId: r.mal_id,
  title: r.title,
  romaji: r.romaji,
  native: r.native,
  format: r.format,
  status: r.status,
  season: r.season,
  year: r.year,
  episodes: r.episodes,
  duration: r.duration,
  source: r.source,
  score: r.score,
  popularity: r.popularity,
  genres: json(r.genres, []),
  tags: json(r.tags, []),
  studios: json(r.studios, []),
  relations: json(r.relations, []),
  recs: json(r.recs, []),
  cover: r.cover,
  banner: r.banner,
  color: r.color,
  description: r.description,
  adult: Boolean(r.adult),
});

export function upsertCatalog(entries: CatalogEntry[], db = getDb()) {
  const ins = db.prepare(`INSERT INTO anime_catalog (anilist_id, mal_id, title, romaji, native, format, status, season, year, episodes, duration, source, score, popularity, genres, tags, studios, relations, recs, cover, banner, color, description, adult, fetched_at)
    VALUES (@anilistId, @malId, @title, @romaji, @native, @format, @status, @season, @year, @episodes, @duration, @source, @score, @popularity, @genres, @tags, @studios, @relations, @recs, @cover, @banner, @color, @description, @adult, @fetchedAt)
    ON CONFLICT(anilist_id) DO UPDATE SET mal_id = excluded.mal_id, title = excluded.title, romaji = excluded.romaji, native = excluded.native, format = excluded.format, status = excluded.status,
      season = excluded.season, year = excluded.year, episodes = excluded.episodes, duration = excluded.duration, source = excluded.source, score = excluded.score, popularity = excluded.popularity,
      genres = excluded.genres, tags = excluded.tags, studios = excluded.studios, relations = excluded.relations, recs = excluded.recs, cover = excluded.cover, banner = excluded.banner,
      color = excluded.color, description = excluded.description, adult = excluded.adult, fetched_at = excluded.fetched_at`);
  const at = nowIso();
  db.transaction(() => {
    for (const e of entries)
      ins.run({ ...e, genres: JSON.stringify(e.genres), tags: JSON.stringify(e.tags), studios: JSON.stringify(e.studios), relations: JSON.stringify(e.relations), recs: JSON.stringify(e.recs), adult: e.adult ? 1 : 0, fetchedAt: at });
  })();
}

export function catalogSize(db = getDb()): number {
  return (db.prepare(`SELECT COUNT(*) n FROM anime_catalog`).get() as { n: number }).n;
}

export function getCatalog(id: number, db = getDb()): CatalogEntry | null {
  const r = db.prepare(`SELECT * FROM anime_catalog WHERE anilist_id = ?`).get(id) as Row | undefined;
  return r ? fromRow(r) : null;
}

/** The catalogue entry for one of your anime, by its AniList or MyAnimeList id. */
export function catalogFor(ids: { anilistId?: number | null; malId?: number | null }, db = getDb()): CatalogEntry | null {
  if (ids.anilistId) {
    const e = getCatalog(ids.anilistId, db);
    if (e) return e;
  }
  if (!ids.malId) return null;
  const r = db.prepare(`SELECT * FROM anime_catalog WHERE mal_id = ? ORDER BY popularity DESC LIMIT 1`).get(ids.malId) as Row | undefined;
  return r ? fromRow(r) : null;
}

/** The whole catalogue (a few thousand rows: fine to score in memory). */
export function allCatalog(db = getDb()): CatalogEntry[] {
  return (db.prepare(`SELECT * FROM anime_catalog WHERE adult = 0`).all() as Row[]).map(fromRow);
}

/* ---------------- the background crawl ---------------- */

export interface CatalogState {
  running: boolean;
  step: string;
  done: number;
  total: number;
  finishedAt: string | null;
  error: string | null;
}
const g = globalThis as unknown as { __catalog?: CatalogState };
export const catalogState = (): CatalogState => (g.__catalog ??= { running: false, step: "", done: 0, total: 0, finishedAt: null, error: null });

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const status = (e as { status?: number }).status;
      if ((status === 429 || status === 500 || status === 502 || status === 503) && attempt < 4) {
        await sleep(15_000 * (attempt + 1));
        continue;
      }
      throw e;
    }
  }
}

type Fetchers = { page: typeof catalogPage; byIds: typeof catalogByIds; byMal: typeof catalogByMalIds };

/** Library anime, and the AniList / MAL ids that tie them to the catalogue. */
export function libraryAnimeIds(db = getDb()) {
  return db.prepare(`SELECT id, anilist_id AS anilistId, mal_id AS malId FROM media WHERE type = 'anime'`).all() as { id: number; anilistId: number | null; malId: number | null }[];
}

export async function crawlCatalog(opts: { pages?: number; fetchers?: Fetchers; db?: DB } = {}): Promise<number> {
  const db = opts.db ?? getDb();
  const f = opts.fetchers ?? { page: catalogPage, byIds: catalogByIds, byMal: catalogByMalIds };
  const s = catalogState();
  const pages = opts.pages ?? TARGET_PAGES;
  let saved = 0;
  // 1) your library first, so your own ratings can be read straight away
  s.step = "Reading your anime";
  const lib = libraryAnimeIds(db);
  const ani = lib.filter((m) => m.anilistId).map((m) => m.anilistId!);
  const mal = lib.filter((m) => !m.anilistId && m.malId).map((m) => m.malId!);
  if (ani.length) {
    const got = await withRetry(() => f.byIds(ani));
    upsertCatalog(got, db);
    saved += got.length;
    await sleep(PAUSE());
  }
  if (mal.length) {
    const got = await withRetry(() => f.byMal(mal));
    upsertCatalog(got, db);
    saved += got.length;
    await sleep(PAUSE());
  }
  // 2) the popular catalogue
  s.step = "Building the catalogue";
  s.total = pages;
  for (let page = 1; page <= pages; page++) {
    const r = await withRetry(() => f.page(page));
    upsertCatalog(r.entries, db);
    saved += r.entries.length;
    s.done = page;
    if (!r.hasNext) break;
    await sleep(PAUSE());
  }
  // 3) anything a library title points at (sequels, fans' picks) that isn't popular enough to be in yet
  s.step = "Filling in related titles";
  const known = new Set((db.prepare(`SELECT anilist_id FROM anime_catalog`).all() as { anilist_id: number }[]).map((r) => r.anilist_id));
  const libIds = new Set([...ani, ...(db.prepare(`SELECT c.anilist_id FROM anime_catalog c JOIN media m ON m.mal_id = c.mal_id WHERE m.type = 'anime'`).all() as { anilist_id: number }[]).map((r) => r.anilist_id)]);
  const want = new Set<number>();
  for (const id of libIds) {
    const e = getCatalog(id, db);
    for (const x of [...(e?.relations ?? []).map((r) => r.id), ...(e?.recs ?? []).map((r) => r.id)]) if (!known.has(x)) want.add(x);
  }
  if (want.size) {
    const got = await withRetry(() => f.byIds([...want].slice(0, 500)));
    upsertCatalog(got, db);
    saved += got.length;
  }
  return saved;
}

export async function runCatalog(opts: { pages?: number } = {}): Promise<CatalogState> {
  const s = catalogState();
  if (s.running) return s;
  Object.assign(s, { running: true, step: "Starting", done: 0, total: 0, error: null });
  try {
    await crawlCatalog(opts);
  } catch (e) {
    s.error = (e as Error).message;
    console.error("[catalog] failed:", e);
  } finally {
    s.running = false;
    s.finishedAt = nowIso();
  }
  return s;
}

/** Scheduler: build it the first time, then refresh weekly. */
export function startCatalogIfStale(db = getDb()) {
  const s = catalogState();
  if (s.running || process.env.NODE_ENV === "test") return;
  // BACKGROUND_JOBS=off means no automatic network refreshes at all, including this one that a
  // page visit starts. (Manual refresh buttons still work.)
  if ((process.env.BACKGROUND_JOBS ?? "").trim().toLowerCase() === "off") return;
  // after a failure (AniList down), wait an hour before trying again
  if (s.error && s.finishedAt && Date.now() - Date.parse(s.finishedAt) < 3_600_000) return;
  const last = (db.prepare(`SELECT MAX(fetched_at) t FROM anime_catalog`).get() as { t: string | null }).t;
  if (last && Date.now() - Date.parse(last) < WEEK && catalogSize(db) > 500) return;
  return runCatalog();
}
