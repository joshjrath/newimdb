import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { dataSubdir } from "../db";

/**
 * IMDb's public datasets (https://datasets.imdbws.com, free for personal use) say which
 * series each episode belongs to and its season/episode number. The ratings export doesn't.
 * Files are downloaded once into DATA_DIR/cache/imdb and reused; you can also drop them
 * there by hand.
 */
const BASE = "https://datasets.imdbws.com";
const MAX_AGE_DAYS = 30;
type DatasetName = "title.episode.tsv.gz" | "title.basics.tsv.gz" | "title.ratings.tsv.gz";

export interface EpisodeInfo {
  imdbId: string;
  parentId: string;
  season: number | null;
  episode: number | null;
}

export interface BasicsInfo {
  imdbId: string;
  titleType: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  runtimeMin: number | null;
  genres: string[];
}

export interface EpisodeLookup {
  /** Rated episode → its series and numbers. */
  episodeOf: Map<string, EpisodeInfo>;
  /** Every episode of each series involved, for the full season structure. */
  episodesByParent: Map<string, EpisodeInfo[]>;
  /** Titles, years and genres for those series and episodes. */
  basics: Map<string, BasicsInfo>;
}

export interface LookupProgress {
  stage: string;
  /** 0–1 when known. */
  fraction: number | null;
}

export interface LookupOptions {
  dir?: string;
  download?: (url: string, file: string, onBytes?: (done: number, total: number | null) => void) => Promise<void>;
  onProgress?: (p: LookupProgress) => void;
}

async function downloadTo(url: string, file: string, onBytes?: (done: number, total: number | null) => void) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok || !res.body) throw new Error(`IMDb datasets download failed (HTTP ${res.status}).`);
  const total = Number(res.headers.get("content-length")) || null;
  const tmp = `${file}.part`;
  const body = Readable.fromWeb(res.body as never);
  let done = 0;
  body.on("data", (chunk: Buffer) => {
    done += chunk.length;
    onBytes?.(done, total);
  });
  await pipeline(body, fs.createWriteStream(tmp));
  fs.renameSync(tmp, file); // only a complete file ever gets the real name
}

async function ensureFile(name: DatasetName, label: string, opts: LookupOptions, maxAgeDays = MAX_AGE_DAYS): Promise<string> {
  const dir = opts.dir ?? dataSubdir("cache/imdb");
  const file = path.join(dir, name);
  const fresh = fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < maxAgeDays * 86400_000;
  if (!fresh) {
    opts.onProgress?.({ stage: `Downloading ${label}`, fraction: null });
    await (opts.download ?? downloadTo)(`${BASE}/${name}`, file, (done, total) =>
      opts.onProgress?.({ stage: `Downloading ${label}`, fraction: total ? done / total : null }),
    );
  }
  return file;
}

const nul = (v: string | undefined) => (v == null || v === "\\N" || v === "" ? null : v);
const int = (v: string | undefined) => {
  const s = nul(v);
  return s != null && /^\d+$/.test(s) ? Number(s) : null;
};

/** Stream a gzipped TSV, calling `row` for each data line (header skipped). */
async function eachRow(file: string, row: (cols: string[]) => void, onFraction?: (f: number) => void) {
  const size = fs.statSync(file).size;
  const input = fs.createReadStream(file);
  let read = 0;
  input.on("data", (chunk) => {
    read += chunk.length;
    onFraction?.(size ? read / size : 0);
  });
  const rl = readline.createInterface({ input: input.pipe(createGunzip()), crlfDelay: Infinity });
  let first = true;
  for await (const line of rl) {
    if (first) {
      first = false;
      continue;
    }
    row(line.split("\t"));
  }
}

/**
 * Two passes over title.episode (find the series of each rated episode, then every episode
 * of those series) and one over title.basics (their titles and genres).
 */
export async function lookupEpisodes(ratedEpisodeIds: Set<string>, seriesIds: Set<string>, opts: LookupOptions = {}): Promise<EpisodeLookup> {
  const step = (stage: string) => (f: number) => opts.onProgress?.({ stage, fraction: f });
  const episodeFile = await ensureFile("title.episode.tsv.gz", "IMDb's episode list", opts);
  const toInfo = (c: string[]): EpisodeInfo => ({ imdbId: c[0], parentId: c[1], season: int(c[2]), episode: int(c[3]) });

  const episodeOf = new Map<string, EpisodeInfo>();
  await eachRow(episodeFile, (c) => {
    if (ratedEpisodeIds.has(c[0])) episodeOf.set(c[0], toInfo(c));
  }, step("Finding the show for each rated episode"));
  const parents = new Set([...seriesIds, ...[...episodeOf.values()].map((e) => e.parentId)]);

  const episodesByParent = new Map<string, EpisodeInfo[]>();
  await eachRow(episodeFile, (c) => {
    if (!parents.has(c[1])) return;
    const list = episodesByParent.get(c[1]) ?? [];
    list.push(toInfo(c));
    episodesByParent.set(c[1], list);
  }, step("Building each show's seasons"));

  const wanted = new Set(parents);
  for (const list of episodesByParent.values()) for (const e of list) wanted.add(e.imdbId);
  const basics = new Map<string, BasicsInfo>();
  const basicsFile = await ensureFile("title.basics.tsv.gz", "IMDb's title list", opts);
  await eachRow(basicsFile, (c) => {
    if (!wanted.has(c[0])) return;
    const title = nul(c[2]) ?? c[0];
    const orig = nul(c[3]);
    basics.set(c[0], {
      imdbId: c[0],
      titleType: c[1],
      title,
      originalTitle: orig && orig !== title ? orig : null,
      year: int(c[5]),
      runtimeMin: int(c[7]),
      genres: (nul(c[8]) ?? "").split(",").filter(Boolean),
    });
  }, step("Reading episode titles and genres"));
  return { episodeOf, episodesByParent, basics };
}

/** IMDb's public rating (out of 10) and vote count for these titles, from IMDb's daily file. */
export async function imdbRatings(ids: Set<string>, opts: LookupOptions = {}): Promise<Map<string, { rating: number; votes: number }>> {
  const out = new Map<string, { rating: number; votes: number }>();
  if (!ids.size) return out;
  const file = await ensureFile("title.ratings.tsv.gz", "IMDb's ratings", opts, 3); // ratings move; keep it fresh
  await eachRow(file, (c) => {
    if (ids.has(c[0])) out.set(c[0], { rating: Number(c[1]), votes: Number(c[2]) });
  }, (f) => opts.onProgress?.({ stage: "Reading IMDb's ratings", fraction: f }));
  return out;
}

/**
 * IMDb's episode and title files are large (≈250 MB), so they're deleted a day after
 * they were last needed; an import or repair downloads them again if it ever needs them.
 */
export function pruneDatasetCache(maxAgeHours = 24, dir = dataSubdir("cache/imdb")): number {
  let freed = 0;
  for (const name of ["title.episode.tsv.gz", "title.basics.tsv.gz"]) {
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (Date.now() - Math.max(st.mtimeMs, st.atimeMs) > maxAgeHours * 3600_000) {
        fs.rmSync(file, { force: true });
        freed += st.size;
      }
    } catch {}
    fs.rmSync(`${file}.part`, { force: true });
  }
  return freed;
}

export interface AnimeImdbQuery {
  key: number;
  /** English title, romaji, and the series name without "Season 2" etc. */
  titles: string[];
  year: number | null;
  /** A film rather than a series. */
  movie: boolean;
  /** A later season: IMDb lists the whole show once, under an earlier year. */
  sequel: boolean;
}

const normTitle = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Anime on IMDb, by title: one pass over IMDb's title list (animation only, the right kind
 * of title, a close year), then its ratings. The best-voted match wins. Returns key → IMDb
 * id, rating and votes; keys with no confident match are left out.
 */
export async function findAnimeOnImdb(queries: AnimeImdbQuery[], given: LookupOptions = {}): Promise<Map<number, { imdbId: string; rating: number | null; votes: number }>> {
  // One bar for the whole lookup: each step fills its share (a cached file skips its download).
  const SHARE: [RegExp, number, number][] = [
    [/title list/i, 0, 0.4],
    [/matching/i, 0.4, 0.45],
    [/downloading.*ratings/i, 0.85, 0.08],
    [/ratings/i, 0.93, 0.07],
  ];
  const opts: LookupOptions = {
    ...given,
    onProgress: (p) => {
      const share = SHARE.find(([re]) => re.test(p.stage));
      given.onProgress?.({ stage: p.stage, fraction: share ? share[1] + share[2] * (p.fraction ?? 0) : p.fraction });
    },
  };
  const byTitle = new Map<string, AnimeImdbQuery[]>();
  for (const q of queries)
    for (const t of new Set(q.titles.map(normTitle).filter((t) => t.length >= 2)))
      byTitle.set(t, [...(byTitle.get(t) ?? []), q]);
  const candidates = new Map<number, string[]>();
  if (byTitle.size) {
    const file = await ensureFile("title.basics.tsv.gz", "IMDb's title list", opts);
    const SERIES = new Set(["tvSeries", "tvMiniSeries", "tvSpecial"]);
    await eachRow(file, (c) => {
      if (!(nul(c[8]) ?? "").includes("Animation")) return;
      const isMovie = c[1] === "movie" || c[1] === "tvMovie";
      if (!isMovie && !SERIES.has(c[1])) return;
      const year = int(c[5]);
      for (const t of new Set([nul(c[2]), nul(c[3])].filter((x): x is string => Boolean(x)).map(normTitle))) {
        for (const q of byTitle.get(t) ?? []) {
          if (q.movie !== isMovie) continue;
          if (q.year != null && year != null && (q.sequel ? year > q.year + 1 : Math.abs(year - q.year) > 1)) continue;
          candidates.set(q.key, [...new Set([...(candidates.get(q.key) ?? []), c[0]])]);
        }
      }
    }, (f) => opts.onProgress?.({ stage: "Matching anime on IMDb", fraction: f }));
  }
  const ratings = await imdbRatings(new Set([...candidates.values()].flat()), opts);
  const out = new Map<number, { imdbId: string; rating: number | null; votes: number }>();
  for (const [key, ids] of candidates) {
    const best = ids.map((id) => ({ imdbId: id, rating: ratings.get(id)?.rating ?? null, votes: ratings.get(id)?.votes ?? 0 })).sort((a, b) => b.votes - a.votes)[0];
    if (best) out.set(key, best);
  }
  return out;
}
