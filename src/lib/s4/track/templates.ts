/**
 * Tracking templates and subtypes (Sprint 04, track area).
 *
 * A template only decides which kinds of checklist items a game's page offers first; nothing is
 * ever hidden or deleted by changing it, and every item kind stays available under "More".
 *
 * Subtypes refine an existing kind without a new top-level kind: an audiobook is a book you
 * listen to, a webtoon is a comic read by chapter, a visual novel is a game with routes.
 */
import type { MediaType } from "../../domain/types";

export const GAME_ITEM_KINDS = ["quest", "mission", "chapter", "boss", "achievement", "dlc", "ending", "route", "mod", "collectible", "other"] as const;
export type GameItemKind = (typeof GAME_ITEM_KINDS)[number];
export const GAME_ITEM_LABEL: Record<GameItemKind, [string, string]> = {
  quest: ["Quest", "Quests"], mission: ["Mission", "Missions"], chapter: ["Chapter", "Chapters"], boss: ["Boss", "Bosses"],
  achievement: ["Achievement", "Achievements"], dlc: ["DLC / expansion", "DLC & expansions"], ending: ["Ending", "Endings"],
  route: ["Route", "Routes"], mod: ["Mod", "Mods"], collectible: ["Collectible", "Collectibles"], other: ["Item", "Other"],
};

export const TRACK_TEMPLATES = {
  rpg: { label: "RPG", kinds: ["quest", "boss", "ending", "dlc", "achievement"] },
  "open-world": { label: "Open world", kinds: ["quest", "collectible", "boss", "dlc", "achievement"] },
  linear: { label: "Linear / story", kinds: ["chapter", "boss", "ending", "dlc", "achievement"] },
  roguelike: { label: "Roguelike", kinds: ["boss", "ending", "achievement", "other"] },
  "live-service": { label: "Live service / multiplayer", kinds: ["mission", "achievement", "dlc", "other"] },
  sports: { label: "Sports / racing", kinds: ["mission", "achievement", "other"] },
  puzzle: { label: "Puzzle", kinds: ["chapter", "collectible", "achievement"] },
  "visual-novel": { label: "Visual novel", kinds: ["route", "ending", "chapter", "achievement"] },
  general: { label: "General", kinds: ["mission", "boss", "ending", "dlc", "achievement"] },
} as const satisfies Record<string, { label: string; kinds: readonly GameItemKind[] }>;
export type TrackTemplate = keyof typeof TRACK_TEMPLATES;
export const TEMPLATE_KEYS = Object.keys(TRACK_TEMPLATES) as TrackTemplate[];

/** Subtypes per stored kind. The stored kind never changes; a subtype only adjusts words and panels. */
export const SUBTYPES = {
  book: { novel: "Novel", nonfiction: "Non-fiction", audiobook: "Audiobook", light_novel: "Light novel", poetry: "Poetry", short_stories: "Short stories" },
  manga: { manga: "Manga", manhwa: "Manhwa", manhua: "Manhua", webtoon: "Webtoon", light_novel: "Light novel (illustrated)" },
  comic: { comic: "Comic", graphic_novel: "Graphic novel", webcomic: "Webcomic", webtoon: "Webtoon" },
  game: { game: "Game", visual_novel: "Visual novel" },
  tv: { series: "Series", western_animation: "Western animation", documentary_series: "Documentary series", podcast: "Podcast (video)", live_event: "Live event / theatre recording" },
  movie: { film: "Film", documentary: "Documentary", concert: "Concert film", theatre: "Theatre", live_event: "Live event" },
  anime: { anime: "Anime" },
} as const satisfies Record<MediaType, Record<string, string>>;
export type Subtype = { [K in MediaType]: keyof (typeof SUBTYPES)[K] }[MediaType];

export function subtypeLabel(type: MediaType, subtype: string | null | undefined): string | null {
  if (!subtype) return null;
  return (SUBTYPES[type] as Record<string, string>)[subtype] ?? null;
}
export function isSubtypeOf(type: MediaType, subtype: string): boolean {
  return Object.prototype.hasOwnProperty.call(SUBTYPES[type], subtype);
}
/** Listening subtypes track minutes (sessions with unit 'min') rather than pages. */
export const isListening = (subtype: string | null | undefined) => subtype === "audiobook" || subtype === "podcast";
