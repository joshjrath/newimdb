/** Release calendar: shared between the server and the page. */

export const RELEASE_RANGES = [
  { key: "week", label: "1 week", days: 7 },
  { key: "month", label: "1 month", days: 31 },
  { key: "3m", label: "3 months", days: 92 },
  { key: "6m", label: "6 months", days: 183 },
  { key: "year", label: "1 year", days: 366 },
] as const;
export type ReleaseRange = (typeof RELEASE_RANGES)[number]["key"];
export const rangeDays = (k: string) => RELEASE_RANGES.find((r) => r.key === k)?.days ?? 92;

export const RELEASE_REGIONS = [
  ["US", "United States"],
  ["GB", "United Kingdom"],
  ["CA", "Canada"],
  ["AU", "Australia"],
  ["IE", "Ireland"],
  ["NZ", "New Zealand"],
  ["IN", "India"],
  ["DE", "Germany"],
  ["FR", "France"],
  ["ES", "Spain"],
  ["IT", "Italy"],
  ["NL", "Netherlands"],
  ["SE", "Sweden"],
  ["BR", "Brazil"],
  ["MX", "Mexico"],
  ["JP", "Japan"],
  ["KR", "South Korea"],
] as const;

export type PlannedIn = "theater" | "streaming";

export interface ReleaseMovie {
  tmdbId: number;
  title: string;
  originalTitle: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  overview: string | null;
  genres: string[];
  language: string | null;
  popularity: number;
  voteAverage: number;
  /** In cinemas in the region (wide, or limited when that's all there is). */
  theater: string | null;
  limited: boolean;
  digital: string | null;
  physical: string | null;
  certification: string | null;
}

/** What you already have for a release. */
export interface ReleaseMine {
  mediaId: number;
  href: string;
  wanted: boolean;
  watched: boolean;
  status: string | null;
  plannedIn: PlannedIn | null;
  priority: number;
  people: { id: number; name: string }[];
}

export interface ReleaseTimeline {
  region: string;
  from: string;
  to: string;
  fetchedAt: string;
  movies: ReleaseMovie[];
  mine: Record<number, ReleaseMine>;
  /** Set when TMDB isn't configured or couldn't be reached. */
  error?: string;
}

export type AnticipationState = "upcoming" | "out" | "watched" | "skipped";

export interface Anticipated {
  mediaId: number;
  href: string;
  title: string;
  posterUrl: string | null;
  tmdbId: number | null;
  releaseDate: string | null;
  digitalDate: string | null;
  plannedIn: PlannedIn | null;
  priority: number;
  note: string;
  addedAt: string;
  people: { id: number; name: string }[];
  state: AnticipationState;
  watchedOn: string | null;
  watchedIn: PlannedIn | null;
  rating: number | null;
  /** Days from release to your watch (when both are known). */
  daysAfter: number | null;
}

export interface AnticipationStats {
  total: number;
  upcoming: number;
  out: number;
  watched: number;
  skipped: number;
  /** Watched / released (so things not out yet don't count against you). */
  hitRate: number | null;
  theaterPlanned: number;
  theaterKept: number;
  averageDaysAfter: number | null;
  openingWeekend: number;
  byPerson: { id: number; name: string; wanted: number; watched: number }[];
  nextUp: Anticipated[];
}

const DAY = 86_400_000;
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => isoDay(new Date(Date.parse(iso + "T12:00:00Z") + n * DAY));
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / DAY);

/** "Today", "Tomorrow", "in 12 days", "3 days ago". */
export function relativeDay(date: string, today: string): string {
  const d = daysBetween(today, date);
  if (d === 0) return "Today";
  if (d === 1) return "Tomorrow";
  if (d === -1) return "Yesterday";
  if (d > 0) return d < 60 ? `in ${d} days` : `in ${Math.round(d / 30.4)} months`;
  return -d < 60 ? `${-d} days ago` : `${Math.round(-d / 30.4)} months ago`;
}

/** Monday of the week a date is in. */
export function weekOf(date: string): string {
  const d = new Date(date + "T12:00:00Z");
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}
