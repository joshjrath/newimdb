import type { MediaType } from "../domain/types";

/**
 * Shared shapes between the Sprint 03 intelligence areas. Each area implements its own module;
 * others (the Assistant, Home) only rely on these types.
 *
 * Honesty rules for every producer:
 *  - `evidence` lists the records a claim rests on (never invented);
 *  - `state` says when there isn't enough data instead of guessing;
 *  - external catalogue items carry `origin` ("library" | "live" | "cached" | "sample");
 *  - nothing here writes to personal records.
 */

export interface Evidence {
  /** e.g. "You rated it 4.5", "3 of your 5-star films share Neo-noir". */
  text: string;
  /** Optional link to the supporting record. */
  href?: string;
}

export interface TitleCard {
  /** 'media:<id>' for library titles, '<provider>:<id>' for catalogue items. */
  key: string;
  mediaId?: number;
  type: MediaType;
  title: string;
  year?: number | null;
  posterUrl?: string | null;
  href?: string;
  origin: "library" | "live" | "cached" | "sample";
  /** Short status/progress line (spoiler-safe). */
  line?: string;
}

export type DataState = "ok" | "insufficient" | "empty" | "unavailable";

// ---- recommendations (taste area) -----------------------------------------------------------
export const REC_MODES = ["for-you", "hidden-gems", "finish-something", "something-different", "favorites", "together", "short", "long", "backlog", "services"] as const;
export type RecMode = (typeof REC_MODES)[number];
export interface Rec extends TitleCard {
  score: number;
  /** Why this was picked: at least one reason, each grounded in your records. */
  reasons: Evidence[];
  /** Estimated time commitment, labelled by how it's known. */
  commitment?: Duration;
  /** Sprint 05: predicted enjoyment (a forecast, never a rating; never saved as one). */
  forecast?: Forecast;
}

/** A predicted rating on your 0.5–5 scale with an honest range and confidence. Never stored as a rating. */
export interface Forecast {
  stars: number;
  low: number;
  high: number;
  confidence: "low" | "medium" | "high";
  /** Why the confidence is what it is, in plain words. */
  why: string;
}
export interface RecResult {
  mode: RecMode;
  state: DataState;
  items: Rec[];
  /** What the results are based on, e.g. "142 ratings, 18 completed games". */
  basis: string;
  /** Set when external providers were asked: which answered live, cached or not at all. */
  providers?: { name: string; state: "live" | "cached" | "unavailable" | "unconfigured" }[];
}
export interface RecOptions {
  limit?: number;
  types?: MediaType[];
  maxMinutes?: number;
  spaceId?: number;
  /** Titles to choose between (Assistant "decide between"). */
  among?: number[];
}

// ---- durations (planner area) ---------------------------------------------------------------
export interface Duration {
  minutes: number | null;
  /** verified = provider runtime; user = your estimate; assumed = typical length; unknown = no figure. */
  basis: "verified" | "user" | "assumed" | "unknown";
  label: string;
}

// ---- planner --------------------------------------------------------------------------------
export const PLAN_MODES = ["tonight", "weekend", "week", "month", "vacation", "backlog", "catch-up", "franchise", "together", "short-break", "long-session"] as const;
export type PlanMode = (typeof PLAN_MODES)[number];
export interface PlanStep {
  card: TitleCard;
  /** e.g. "Episodes 5–6", "Chapters 41–48", "Play for 90 minutes". */
  what: string;
  duration: Duration;
  why: Evidence[];
}
export interface PlanSuggestion {
  mode: PlanMode;
  state: DataState;
  /** Total budget asked for, in minutes (null = open-ended). */
  budgetMin: number | null;
  steps: PlanStep[];
  /** Sum of known minutes, and how many steps had no known length. */
  totals: { knownMin: number; unknownSteps: number };
  note?: string;
}
export interface PlanOptions {
  budgetMin?: number;
  spaceId?: number;
  franchiseId?: number;
  /** For catch-up: the release to be ready for. */
  releaseEventId?: number;
  from?: string;
  to?: string;
}

// ---- Entertainment DNA (taste area) ---------------------------------------------------------
export interface DnaFacet {
  dimension: "genre" | "theme" | "kind" | "creator" | "franchise" | "period" | "character";
  value: string;
  /** Enjoyment relative to your own average (−1…1), separate from how often you watch it. */
  enjoyment: number | null;
  frequency: number;
  completionRate: number | null;
  /** Sample size and a plain-language confidence. */
  n: number;
  confidence: "low" | "medium" | "high";
  evidence: Evidence[];
  adjusted?: "more" | "less" | "not_me" | "hide";
}
export interface Dna {
  state: DataState;
  basis: string;
  facets: DnaFacet[];
  averageRating: number | null;
}

// ---- Arena (taste area) ---------------------------------------------------------------------
export interface ArenaStanding {
  entityId: number;
  label: string;
  imageUrl?: string | null;
  href?: string;
  rating: number;
  /** ± uncertainty on the same scale. */
  uncertainty: number;
  matches: number;
  rank: number;
  movement?: number;
}

// ---- Services (life area) -------------------------------------------------------------------
export interface ServicesInsight {
  state: DataState;
  /** Spend per currency; a combined figure only when rates are configured. */
  monthly: { currency: string; cents: number }[];
  annual: { currency: string; cents: number }[];
  combined: { currency: string; monthlyCents: number; annualCents: number } | null;
  renewals: { serviceId: number; name: string; on: string; cents: number | null; currency: string | null }[];
  perService: { serviceId: number; name: string; recordedMin: number; titles: number; queued: number; note: string }[];
}

// ---- Notifications / briefing (life area) ---------------------------------------------------
export interface NotificationItem {
  id: number;
  category: string;
  title: string;
  body: string;
  href: string | null;
  createdAt: string;
  read: boolean;
  sources: Evidence[];
}
export interface Briefing {
  date: string;
  lines: { text: string; href?: string; category: string }[];
  sources: Evidence[];
}

// ---- Wrapped (visual area) ------------------------------------------------------------------
export type WrappedPeriod = { kind: "year"; year: number } | { kind: "month"; year: number; month: number } | { kind: "lifetime" };
