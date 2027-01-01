import { startKeywordJob } from "../genres/keywords";
import { startPosterJob } from "../posters/job";
import { startAnimeCheck } from "../anime/job";
import { autoMergeDuplicates } from "../repo/duplicates";
import { repairDone, repairInflatedShows } from "./repair";
import { pruneDatasetCache } from "../imdb/datasets";
import { groupAnimeFranchises } from "../repo/franchise";
import { upgradeGenreRules } from "../repo/genres";
import { applyAutoStatus, dropStaleOnce, undoBetweenSeasonDrops } from "../repo/autoStatus";
import { startRecommendationsIfStale } from "../recommend/job";
import { startCatalogIfStale } from "../repo/catalog";
import { runFillerCheck } from "../anime/filler";
import { refreshImdbRatings } from "../imdb/ratingsJob";
import { getDb } from "../db";
import { announceFreeze } from "../freeze";
import { jobAllowed, runJob } from "../jobs";
import { tvmazeEpisodesBySeason, tvmazeLookupImdb } from "../providers/tvmaze";
import { tmdbConfigured, tmdbFindByImdb, tmdbTv } from "../providers/tmdb";
import { fillEmptyMetadata } from "../repo/media";
import { allShows, dueShows, markSynced, removeLeftoverEpisodes, removePlaceholderSeasons, syncShowEpisodes, type DueShow, type SyncEpisode } from "../repo/episodeSync";

/**
 * The automatic new-episode check. Runs on the server every 15 minutes, a small batch at a
 * time, so every show is checked at least daily (shows you're watching every 6 hours)
 * without hammering TVmaze (≈20 requests per 10 seconds) or TMDB.
 */

export interface SyncState {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  checked: number;
  total: number;
  added: number;
  newSeasons: number;
  /** Shows that got new episodes in the latest run. */
  updated: { id: number; title: string; added: number }[];
  noMatch: number;
  failed: number;
}

const g = globalThis as unknown as { __episodeSync?: SyncState; __episodeTimer?: ReturnType<typeof setInterval> };
const state = (): SyncState =>
  (g.__episodeSync ??= { running: false, startedAt: null, finishedAt: null, checked: 0, total: 0, added: 0, newSeasons: 0, updated: [], noMatch: 0, failed: 0 });

export const syncState = () => state();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TVMAZE_GAP_MS = 600;

async function episodesFor(show: DueShow): Promise<{ bySeason: Map<number, SyncEpisode[]>; provider: string; showRef: string } | null> {
  let tvmazeId = show.tvmazeId;
  if (!tvmazeId && show.imdbId) {
    const hit = await tvmazeLookupImdb(show.imdbId);
    tvmazeId = hit?.tvmazeId ?? null;
    await sleep(TVMAZE_GAP_MS);
    // Fill the poster while we're here (only if it's empty).
    if (hit) fillEmptyMetadata(show.id, { tvmazeId: hit.tvmazeId, posterUrl: hit.posterUrl, overview: hit.overview });
  }
  if (tvmazeId) {
    const bySeason = await tvmazeEpisodesBySeason(tvmazeId);
    await sleep(TVMAZE_GAP_MS);
    return { bySeason, provider: "tvmaze", showRef: String(tvmazeId) };
  }
  if (!tmdbConfigured()) return null;
  let tmdbId = show.tmdbId;
  if (!tmdbId && show.imdbId) {
    const hit = await tmdbFindByImdb(show.imdbId, "tv");
    tmdbId = hit?.tmdbId ?? null;
    if (hit) fillEmptyMetadata(show.id, { tmdbId: hit.tmdbId, posterUrl: hit.posterUrl, backdropUrl: hit.backdropUrl, overview: hit.overview });
  }
  if (!tmdbId) return null;
  const d = await tmdbTv(String(tmdbId));
  const bySeason = new Map<number, SyncEpisode[]>();
  for (const s of d.segments) {
    if (s.seasonNumber == null || !s.episodes) continue;
    bySeason.set(s.seasonNumber, s.episodes.map((e) => ({ ...e, airDate: e.airDate ?? "TBA" })));
  }
  return { bySeason, provider: "tmdb", showRef: String(tmdbId) };
}

/** Check a batch of shows (the ones due, or every show when `all`). One run at a time. */
export async function runEpisodeSync(opts: { limit?: number; all?: boolean } = {}): Promise<SyncState> {
  const s = state();
  if (s.running) return s;
  const shows = opts.all ? allShows() : dueShows(opts.limit ?? 40);
  Object.assign(s, { running: true, startedAt: new Date().toISOString(), finishedAt: null, checked: 0, total: shows.length, added: 0, newSeasons: 0, updated: [], noMatch: 0, failed: 0 });
  try {
    for (const show of shows) {
      try {
        const found = await episodesFor(show);
        if (!found) {
          s.noMatch++;
          markSynced(show.id, "No TVmaze or TMDB match for this show.");
        } else {
          const r = syncShowEpisodes(show.id, found.bySeason, found);
          s.added += r.added;
          s.newSeasons += r.newSeasons;
          if (r.added) s.updated.push({ id: show.id, title: show.title, added: r.added });
        }
      } catch (e) {
        s.failed++;
        markSynced(show.id, `Couldn't check: ${(e as Error).message}`);
      }
      s.checked++;
    }
  } finally {
    s.running = false;
    s.finishedAt = new Date().toISOString();
  }
  return s;
}

/** Check one show now (the "Check for new episodes" button on its page). */
export async function syncOneShow(mediaId: number): Promise<{ added: number; newSeasons: number; note: string | null }> {
  const show = allShows().find((x) => x.id === mediaId);
  if (!show) return { added: 0, newSeasons: 0, note: "Only TV shows and anime are checked." };
  try {
    const found = await episodesFor(show);
    if (!found) {
      markSynced(show.id, "No TVmaze or TMDB match for this show.");
      return { added: 0, newSeasons: 0, note: "TVmaze and TMDB don't have this show (or its IMDb id), so dates can't be checked." };
    }
    const r = syncShowEpisodes(show.id, found.bySeason, found);
    if (jobAllowed("cleanup")) {
      removeLeftoverEpisodes(undefined, [show.id]);
      removePlaceholderSeasons(undefined, [show.id]);
    }
    if (jobAllowed("status")) applyAutoStatus(undefined, { mediaIds: [show.id] });
    const note = (getDb().prepare(`SELECT episodes_sync_note n FROM media WHERE id = ?`).get(show.id) as { n: string | null }).n;
    return { added: r.added, newSeasons: r.newSeasons, note };
  } catch (e) {
    markSynced(show.id, `Couldn't check: ${(e as Error).message}`);
    return { added: 0, newSeasons: 0, note: `Couldn't check: ${(e as Error).message}` };
  }
}

/** Start the background schedule (called once at server start). */
export function startEpisodeScheduler() {
  if (g.__episodeTimer || process.env.EPISODE_SYNC === "off") return;
  getDb();
  announceFreeze();
  try {
    upgradeGenreRules(); // e.g. a "Marvel" filter added by name gets the Marvel preset
  } catch (e) {
    console.error("[genres] upgrade failed:", e);
  }
  const tick = () => {
    try {
      pruneDatasetCache(); // IMDb's big files go once they haven't been needed for a day
    } catch {}
    // Each job has its own switch (Settings → System) and status. Jobs that can merge,
    // delete or rewrite your records never run while the data freeze is on (src/lib/jobs.ts,
    // src/lib/freeze.ts). Metadata jobs keep running.
    // Fix shows the old sync inflated before syncing anything else (once).
    if (jobAllowed("cleanup") && !repairDone()) {
      runJob("cleanup", () => repairInflatedShows());
      return;
    }
    runJob("duplicates", () => autoMergeDuplicates()); // titles that share an id never stay twice
    runJob("cleanup", () => {
      removePlaceholderSeasons(); // planned seasons IMDb lists as "Episode #2.1"… aren't real yet
      removeLeftoverEpisodes(); // undated leftovers after a long-finished season's finale
    });
    runJob("status", () => {
      undoBetweenSeasonDrops(); // once: finished shows dropped only because of a newer season come back
      dropStaleOnce(); // once: shows untouched for 6 months are set to Dropped
      applyAutoStatus(); // status follows progress (never over a status you picked)
    });
    runJob("franchise", () => groupAnimeFranchises()); // anime films, OVAs and extra seasons go inside their series
    runJob("category", () => startAnimeCheck()); // anime filed under TV Shows or Movies moves to Anime
    runJob("posters", () => startPosterJob({ quiet: true })); // any title still missing a poster gets one
    runJob("recommendations", () => startRecommendationsIfStale()); // your Recommended page, refreshed daily
    runJob("catalog", () => startCatalogIfStale()); // the anime catalogue behind Discover, weekly
    runJob("imdb", () => refreshImdbRatings()); // IMDb rating on every title
    runJob("filler", () => runFillerCheck()); // filler from animefillerlist.com
    runJob("episodes", () => runEpisodeSync({ limit: 40 }));
    runJob("keywords", () => startKeywordJob({ quiet: true })); // newly added titles pick up keyword genres (e.g. Superhero) too
  };
  // One failing step never stops the site or the later checks.
  const safeTick = () => {
    try {
      tick();
    } catch (e) {
      console.error("[background] check failed (will retry):", e);
    }
  };
  setTimeout(safeTick, 30_000);
  g.__episodeTimer = setInterval(safeTick, 15 * 60_000);
}
