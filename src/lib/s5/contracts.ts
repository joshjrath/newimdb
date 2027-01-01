/**
 * Sprint 05 shared contracts. Areas exchange these; each area owns its own modules.
 * Add fields, don't rename them. Schema is migrations 34–35 in src/lib/db.ts (central; areas
 * never add migrations themselves).
 */

/** Where a Time Machine fact comes from. Only 'recorded' events happened at their time. */
export type HistorySource = "recorded" | "correction" | "retrospective" | "import" | "sync";

/** Kinds written to history_event. New kinds may be added; existing meanings must not change. */
export type HistoryKind =
  | "rating_changed" | "status_changed" | "started" | "completed" | "review_edited"
  | "rewatch_logged" | "favourite_added" | "favourite_removed" | "character_rated" | "rank_changed"
  | "award_finalized" | "franchise_milestone" | "journal_written" | "moment_recorded" | "challenge_completed"
  // Sprint 05 play area (additive): a draft or tournament you finished. Never a rating change.
  | "tournament_completed" | "draft_completed";

export type HistorySubject = "media" | "character" | "franchise" | "board" | "award" | "journal" | "moment" | "challenge" | "tournament" | "draft";

/** Provenance labels shown wherever imported or external data appears (§1.5, §3.2, §12.2). */
export type DataProvenance = "live" | "file" | "mock" | "fixture" | "user" | "provider" | "derived" | "unavailable";

/** Routes owned by each Sprint 05 area (the UX area wires navigation and search to them). */
export const S5_ROUTES = {
  timeMachine: "/history",
  timeMachineCompare: "/history/compare",
  ratingIntelligence: "/insights/ratings",
  drafts: "/arena/drafts",
  tournaments: "/arena/tournaments",
  matchups: "/arena/matchups",
  journal: "/journal",
  profile: "/profile",
  publicProfile: "/u",            // public profile (only when visibility = public)
  unlistedProfile: "/p",          // /p/<token> (revocable link)
  connections: "/studio/connections",
  libraryHealth: "/studio/health",
  syncCenter: "/studio/devices",  // offline queue, conflicts, recovery
} as const;
