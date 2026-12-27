/** Anime seasons (Winter/Spring/Summer/Fall), shared by the server and the page. */

export type AnimeSeasonName = "WINTER" | "SPRING" | "SUMMER" | "FALL";
export const SEASONS: AnimeSeasonName[] = ["WINTER", "SPRING", "SUMMER", "FALL"];
export interface SeasonKey {
  season: AnimeSeasonName;
  year: number;
}

/** Jan–Mar Winter, Apr–Jun Spring, Jul–Sep Summer, Oct–Dec Fall. */
export function seasonFor(d: Date): SeasonKey {
  return { season: SEASONS[Math.floor(d.getUTCMonth() / 3)], year: d.getUTCFullYear() };
}
export function shiftSeason(k: SeasonKey, n: number): SeasonKey {
  const i = k.year * 4 + SEASONS.indexOf(k.season) + n;
  return { season: SEASONS[((i % 4) + 4) % 4], year: Math.floor(i / 4) };
}
export const sameSeason = (a: SeasonKey, b: SeasonKey) => a.season === b.season && a.year === b.year;
export const seasonLabel = (k: SeasonKey) => `${k.season[0]}${k.season.slice(1).toLowerCase()} ${k.year}`;
export const seasonParam = (k: SeasonKey) => `${k.season.toLowerCase()}-${k.year}`;
export function parseSeasonParam(s: string | null | undefined): SeasonKey | null {
  const m = /^(winter|spring|summer|fall)-(\d{4})$/.exec(s ?? "");
  return m ? { season: m[1].toUpperCase() as AnimeSeasonName, year: Number(m[2]) } : null;
}
export const SEASON_ICON: Record<AnimeSeasonName, string> = { WINTER: "❄", SPRING: "✿", SUMMER: "☀", FALL: "🍁" };

/**
 * Where a seasonal show stands for you:
 * continue: you're watching it · seen: finished · planned: on your list · dropped: you dropped it
 * sequel: a new cour/season of something you watch (already counted, so not a "new" pick)
 * sequel_dropped: a new cour of something you dropped · new: nothing to do with your list
 */
export type SeasonState = "continue" | "seen" | "planned" | "dropped" | "sequel" | "sequel_dropped" | "new";

export interface LibraryRef {
  mediaId: number;
  href: string;
  title: string;
  status: string | null;
  watched: number;
  total: number;
  /** Set when this exact cour is already a part of the series. */
  segmentLabel: string | null;
  segmentWatched: number | null;
  segmentTotal: number | null;
  /** New seasons of this show are added automatically (it's linked to TVmaze or TMDB). */
  autoSync: boolean;
  imdbId: string | null;
  imdbRating: number | null;
  imdbVotes: number | null;
}

export interface SeasonEntry {
  id: number;
  idMal: number | null;
  title: string;
  romaji: string | null;
  coverUrl: string | null;
  color: string | null;
  format: string | null;
  episodes: number | null;
  duration: number | null;
  status: string | null;
  startDate: string | null;
  averageScore: number | null;
  popularity: number;
  genres: string[];
  studios: string[];
  source: string | null;
  description: string | null;
  nextEpisode: { episode: number; airingAt: string } | null;
  siteUrl: string | null;
  malScore: number | null;
  malMembers: number | null;
  /** IMDb's score (out of 10). IMDb lists most anime once, so for a later season it's the whole show's ("series"). */
  imdbRating: number | null;
  imdbVotes: number | null;
  imdbId: string | null;
  imdbScope: "this" | "series" | null;
  /** "Season 3", "Part 2"… when it follows something. */
  courLabel: string | null;
  prequelTitle: string | null;
  /** A separate show set in the same world (My Hero Academia: Vigilantes → My Hero Academia). */
  spinoffOf?: string | null;
  /** Which season it's from, when several seasons are shown together (client-side only). */
  seasonTag?: string;
  state: SeasonState;
  mine: LibraryRef | null;
}

export interface SeasonView {
  key: SeasonKey;
  label: string;
  fetchedAt: string | null;
  entries: SeasonEntry[];
  error?: string;
  /** IMDb scores are still being looked up; ask again shortly. */
  imdbPending?: boolean;
  /** How far along that lookup is: the current step and 0–1 (null when unknown). */
  imdbProgress?: { stage: string; fraction: number | null };
}

export const FORMAT_LABEL: Record<string, string> = { TV: "TV", TV_SHORT: "TV short", ONA: "ONA", OVA: "OVA", MOVIE: "Movie", SPECIAL: "Special", MUSIC: "Music" };

/** "Season 3", "Part 2", "2nd Season"… pulled from a title, if it says. */
export function courLabelOf(title: string): string | null {
  const t = title.replace(/\s+/g, " ");
  const m =
    /\b(season\s*\d+(?:\s*part\s*\d+)?)/i.exec(t) ??
    /\b(\d+)(?:st|nd|rd|th)\s+season\b/i.exec(t) ??
    /\b(part\s*\d+|cour\s*\d+|final season(?:\s*part\s*\d+)?)\b/i.exec(t);
  if (!m) return null;
  const s = m[0];
  const nth = /^(\d+)(?:st|nd|rd|th)\s+season$/i.exec(s);
  return nth ? `Season ${nth[1]}` : s.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * A title without its season/part markers but with its subtitle, for matching a later season
 * to its show: "My Hero Academia: Vigilantes Season 2" stays "my hero academia vigilantes", not
 * "my hero academia" (a different show).
 */
export function seriesKey(title: string): string {
  return stripSeason(title.toLowerCase());
}

/** A title without its season/part markers, for matching "JJK Season 3" to "Jujutsu Kaisen". */
export function baseTitle(title: string): string {
  return stripSeason(title.toLowerCase().replace(/\s*[:\-–]\s+.*$/, "")); // drops the subtitle after ": " or " - "
}

function stripSeason(title: string): string {
  return title
    .replace(/\b(the\s+)?(final\s+)?season\s*\d*\b|\b\d+(st|nd|rd|th)\s+season\b|\bpart\s*\d+\b|\bcour\s*\d+\b|\b(ii|iii|iv|v|vi)\b\s*$/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+\d+\s*$/, "")
    .trim();
}
