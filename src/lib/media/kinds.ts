/**
 * Media kinds and what each one can do.
 *
 * The app is built around capabilities, not around "movie vs show": a page asks whether a kind
 * has episodes, a runtime, pages or chapters, and renders accordingly. Adding a kind later
 * (games, books, manga, comics) means describing it here and giving it storage; nothing is
 * pretended — a game is never stored as a TV show with "episodes".
 *
 * `available` says whether the kind has real storage and screens today. Kinds that aren't
 * available are never shown in navigation, filters, search or quick-add (no empty departments).
 * Today movie, tv and anime are available; the database's type column is still limited to those
 * three (see docs/architecture/MEDIA_KINDS.md for the planned forward-only migration that adds
 * the others, with their own progress tables).
 */

/** How progress through a title is counted. */
export type ProgressUnit = "watch" | "episode" | "chapter" | "page" | "issue" | "hour" | "percent";

/** How a title is broken down, when it is. */
export type Subdivision = "season" | "cour" | "arc" | "part" | "volume" | "chapter" | "issue" | "dlc" | "special";

/** A kind of thing you can track. */
export interface MediaKind {
  key: "movie" | "tv" | "anime" | "game" | "book" | "manga" | "comic";
  label: string;
  plural: string;
  /** URL segment for its library. */
  slug: string;
  available: boolean;
  /** The word for "I'm doing it now" ("Watching", "Playing", "Reading"). */
  verb: { doing: string; done: string; planned: string };
  progress: ProgressUnit;
  subdivisions: Subdivision[];
  capabilities: {
    /** Has episodes (or chapters/issues) you rate one by one. */
    unitRatings: boolean;
    /** Has a runtime worth summing in statistics. */
    runtime: boolean;
    /** Can be watched/played/read with other people. */
    companions: boolean;
    /** Has theatrical vs home releases. */
    theatrical: boolean;
    /** Has dated future instalments worth a calendar. */
    releaseCalendar: boolean;
    /** Rewatch/replay/reread sessions. */
    sessions: boolean;
    /** Filler marking (anime). */
    filler: boolean;
    /** Platforms (console, service) matter. */
    platforms: boolean;
  };
  /** External catalogues that identify this kind. */
  providers: string[];
  /** Rankable by default, or only once finished (long series). */
  rankWhen: "always" | "finished";
}

export const MEDIA_KINDS: readonly MediaKind[] = [
  {
    key: "movie", label: "Movie", plural: "Movies", slug: "movies", available: true,
    verb: { doing: "Watching", done: "Watched", planned: "Want to watch" },
    progress: "watch", subdivisions: [],
    capabilities: { unitRatings: false, runtime: true, companions: true, theatrical: true, releaseCalendar: true, sessions: true, filler: false, platforms: false },
    providers: ["tmdb:movie", "imdb", "letterboxd"], rankWhen: "always",
  },
  {
    key: "tv", label: "TV Show", plural: "TV Shows", slug: "tv", available: true,
    verb: { doing: "Watching", done: "Completed", planned: "Plan to watch" },
    progress: "episode", subdivisions: ["season", "special"],
    capabilities: { unitRatings: true, runtime: true, companions: true, theatrical: false, releaseCalendar: true, sessions: true, filler: false, platforms: false },
    providers: ["tmdb:tv", "imdb", "tvmaze"], rankWhen: "finished",
  },
  {
    key: "anime", label: "Anime", plural: "Anime", slug: "anime", available: true,
    verb: { doing: "Watching", done: "Completed", planned: "Plan to watch" },
    progress: "episode", subdivisions: ["season", "cour", "arc", "part", "special"],
    capabilities: { unitRatings: true, runtime: true, companions: true, theatrical: true, releaseCalendar: true, sessions: true, filler: true, platforms: false },
    providers: ["anilist", "mal", "tmdb:tv", "tmdb:movie", "imdb"], rankWhen: "finished",
  },
  {
    key: "game", label: "Game", plural: "Games", slug: "games", available: false,
    verb: { doing: "Playing", done: "Finished", planned: "Want to play" },
    progress: "hour", subdivisions: ["dlc"],
    capabilities: { unitRatings: false, runtime: false, companions: true, theatrical: false, releaseCalendar: true, sessions: true, filler: false, platforms: true },
    providers: ["igdb"], rankWhen: "always",
  },
  {
    key: "book", label: "Book", plural: "Books", slug: "books", available: false,
    verb: { doing: "Reading", done: "Read", planned: "Want to read" },
    progress: "page", subdivisions: ["part"],
    capabilities: { unitRatings: false, runtime: false, companions: false, theatrical: false, releaseCalendar: true, sessions: true, filler: false, platforms: false },
    providers: ["openlibrary", "isbn"], rankWhen: "always",
  },
  {
    key: "manga", label: "Manga", plural: "Manga", slug: "manga", available: false,
    verb: { doing: "Reading", done: "Read", planned: "Plan to read" },
    progress: "chapter", subdivisions: ["volume", "chapter", "arc"],
    capabilities: { unitRatings: true, runtime: false, companions: false, theatrical: false, releaseCalendar: true, sessions: true, filler: false, platforms: false },
    providers: ["anilist", "mal"], rankWhen: "finished",
  },
  {
    key: "comic", label: "Comic", plural: "Comics", slug: "comics", available: false,
    verb: { doing: "Reading", done: "Read", planned: "Want to read" },
    progress: "issue", subdivisions: ["volume", "issue", "arc"],
    capabilities: { unitRatings: true, runtime: false, companions: false, theatrical: false, releaseCalendar: true, sessions: true, filler: false, platforms: false },
    providers: ["comicvine"], rankWhen: "finished",
  },
];

export type KindKey = MediaKind["key"];

const BY_KEY = new Map(MEDIA_KINDS.map((k) => [k.key, k]));
const BY_SLUG = new Map(MEDIA_KINDS.map((k) => [k.slug, k]));

export const kind = (key: string): MediaKind | undefined => BY_KEY.get(key as KindKey);
export const kindBySlug = (slug: string): MediaKind | undefined => BY_SLUG.get(slug);
/** Kinds with real storage and screens: the only ones the interface offers. */
export const availableKinds = (): MediaKind[] => MEDIA_KINDS.filter((k) => k.available);
export const can = (key: string, cap: keyof MediaKind["capabilities"]): boolean => Boolean(kind(key)?.capabilities[cap]);
