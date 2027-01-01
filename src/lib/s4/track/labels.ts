/** Client-safe constants for the track area (no database imports). */
export const CONDITIONS = ["new", "sealed", "mint", "very_good", "good", "fair", "poor"] as const;
export type Condition = (typeof CONDITIONS)[number];
export const CONDITION_LABEL: Record<Condition, string> = { new: "New", sealed: "Sealed", mint: "Mint", very_good: "Very good", good: "Good", fair: "Fair", poor: "Poor" };

/** Mirrors GOAL_METRICS / GOAL_LABEL in repo/eco/prefs (a test keeps them in step). */
export const METRICS = ["books", "pages", "games", "titles", "episodes", "chapters", "minutes_read", "minutes_played"] as const;
export const METRIC_LABEL: Record<(typeof METRICS)[number], string> = { books: "Books finished", pages: "Pages read", games: "Games finished", titles: "Titles finished", episodes: "Episodes watched", chapters: "Chapters read", minutes_read: "Minutes read (recorded)", minutes_played: "Minutes played (recorded)" };

export const money = (cents: number | null, currency: string | null) => (cents == null ? null : `${(cents / 100).toFixed(2)} ${currency ?? ""}`.trim());

/** Minutes as "2 h 5 min" (recorded time only is ever passed in). */
export const fmtMinutes = (min: number | null | undefined) => {
  if (min == null) return "—";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h ? `${h} h ${m ? `${m} min` : ""}`.trim() : `${m} min`;
};
