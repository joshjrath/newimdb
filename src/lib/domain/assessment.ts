import type { EpisodeState } from "./types";

export type Company = "together" | "alone";
/** Stored as a small number in episode_assessment.solo. */
export const companyToDb = (c: Company | null | undefined) => (c === "alone" ? 1 : c === "together" ? 2 : 0);
export const companyFromDb = (n: unknown): Company | null => (n === 1 ? "alone" : n === 2 ? "together" : null);

export interface Assessment {
  state: EpisodeState;
  rating: number | null;
  filler: boolean;
  /** One of your favourite episodes (only ever on a watched one). */
  favorite?: boolean;
  /** Watched with the show's people or on your own; null follows the show's default. */
  company?: Company | null;
}

export interface AssessmentPatch {
  state?: EpisodeState;
  rating?: number | null;
  filler?: boolean;
  favorite?: boolean;
  company?: Company | null;
}

/**
 * The episode assessment rules, shared by the server write path, backup restore
 * and the optimistic UI:
 *  - giving a rating marks the episode watched;
 *  - any state other than watched has no rating;
 *  - filler, and who you watch it with, are independent of both;
 *  - favouriting an episode marks it watched, and only watched episodes stay favourites.
 */
export function resolveAssessment(cur: Assessment, patch: AssessmentPatch): Assessment {
  const state: EpisodeState = patch.rating != null || patch.favorite === true ? "watched" : (patch.state ?? cur.state);
  const rating = state === "watched" ? (patch.rating !== undefined ? patch.rating : cur.rating) : null;
  const favorite = state === "watched" ? (patch.favorite ?? Boolean(cur.favorite)) : false;
  return { state, rating, filler: patch.filler ?? cur.filler, favorite, company: patch.company !== undefined ? patch.company : (cur.company ?? null) };
}

export const UNASSESSED: Assessment = { state: "unwatched", rating: null, filler: false, favorite: false, company: null };
