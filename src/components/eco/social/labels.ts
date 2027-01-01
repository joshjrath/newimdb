/** Client-safe copies of labels defined next to repo code (repo modules import the database and can't ship to the browser). */
export const RELATION_LABEL: Record<string, string> = {
  sequel: "Sequel", prequel: "Prequel", spin_off: "Spin-off", adaptation: "Adaptation", source: "Source material", remake: "Remake",
  reboot: "Reboot", shared_universe: "Same universe", alternate: "Alternate version", side_story: "Side story", related: "Related",
  companion: "Companion", alternate_timeline: "Alternate timeline", user_defined: "Your link",
};
export const SUBJECT_LABEL: Record<string, string> = { character: "Characters", segment: "Seasons", episode: "Episodes", arc: "Arcs", franchise: "Franchises", unit: "Chapters & issues", run: "Playthroughs" };
export const SUBJECTS = ["character", "segment", "episode", "arc", "franchise", "unit", "run"] as const;
export const TIERS = ["S", "A", "B", "C", "D", "F"] as const;
export const GOAL_LABEL: Record<string, string> = { books: "Books finished", pages: "Pages read", games: "Games finished", titles: "Titles finished", episodes: "Episodes watched", chapters: "Chapters read", minutes_read: "Minutes read (recorded)", minutes_played: "Minutes played (recorded)" };
export const GOAL_METRICS = ["books", "pages", "games", "titles", "episodes", "chapters", "minutes_read", "minutes_played"] as const;
